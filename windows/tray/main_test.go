//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"
)

func TestWin32StructSizes(t *testing.T) {
	if got := unsafe.Sizeof(msg{}); got != 48 {
		t.Fatalf("sizeof(msg) = %d, want 48", got)
	}
	if got := unsafe.Sizeof(wndClassExW{}); got != 80 {
		t.Fatalf("sizeof(wndClassExW) = %d, want 80", got)
	}
	if got := unsafe.Sizeof(notifyIconDataW{}); got != 976 {
		t.Fatalf("sizeof(notifyIconDataW) = %d, want 976", got)
	}
	if got := unsafe.Sizeof(jobObjectExtendedLimitInformation{}); got != 144 {
		t.Fatalf("sizeof(jobObjectExtendedLimitInformation) = %d, want 144", got)
	}
	if got := unsafe.Sizeof(processEntry32W{}); got != 568 {
		t.Fatalf("sizeof(processEntry32W) = %d, want 568", got)
	}
}

func TestEnsureDataDirInitializedAndReadSSE(t *testing.T) {
	tmp := t.TempDir()
	appDir := filepath.Join(tmp, "app")
	dataDir := filepath.Join(tmp, "data")
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "package.json"), []byte(`{"version":"4.3.3"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "config.example.json"), []byte(`{"headless":false}`), 0o644); err != nil {
		t.Fatal(err)
	}

	p := pathsConfig{
		AppDir:  appDir,
		DataDir: dataDir,
		LogsDir: filepath.Join(dataDir, "logs"),
	}
	if err := ensureDataDirInitialized(p); err != nil {
		t.Fatalf("ensureDataDirInitialized failed: %v", err)
	}

	envBytes, err := os.ReadFile(filepath.Join(dataDir, ".env"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(envBytes), "ACCOUNT_1_EMAIL") {
		t.Fatalf(".env should not seed dummy ACCOUNT_1_EMAIL: %s", string(envBytes))
	}

	cfgBytes, err := os.ReadFile(filepath.Join(dataDir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(cfgBytes) != `{"headless":false}` {
		t.Fatalf("unexpected seeded config.json: %s", string(cfgBytes))
	}

	app := &appController{botState: "idle"}
	stream := "event: status\ndata: {\"state\":\"running\",\"run\":{\"collected\":150,\"accountsSeen\":1,\"accountsTotal\":2,\"live\":{\"currentAccount\":\"u@example.com\"}}}\n\n"
	app.readSSEStream(strings.NewReader(stream))
	if app.botState != "running" || app.collected != 150 || app.currentAcct != "u@example.com" {
		t.Fatalf("unexpected SSE state: state=%s collected=%d acct=%s", app.botState, app.collected, app.currentAcct)
	}
}

func TestEnsureDataDirRunsTimingMigrationAndReportsFailure(t *testing.T) {
	nodeExe, err := exec.LookPath("node.exe")
	if err != nil {
		t.Fatal(err)
	}
	for _, fail := range []bool{false, true} {
		t.Run(fmt.Sprintf("failure=%v", fail), func(t *testing.T) {
			dir := t.TempDir()
			appDir := filepath.Join(dir, "app")
			dataDir := filepath.Join(dir, "data")
			scriptDir := filepath.Join(appDir, "scripts", "main")
			if err := os.MkdirAll(scriptDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(appDir, "config.example.json"), []byte(`{"headless":false}`), 0o644); err != nil {
				t.Fatal(err)
			}
			script := `require('node:fs').writeFileSync(require('node:path').join(process.argv[2], 'timing-called'), '1')`
			if fail {
				script = `console.error('synthetic migration failure'); process.exitCode = 2`
			}
			if err := os.WriteFile(filepath.Join(scriptDir, "windowsTiming.cjs"), []byte(script), 0o644); err != nil {
				t.Fatal(err)
			}
			err := ensureDataDirInitialized(pathsConfig{AppDir: appDir, DataDir: dataDir, LogsDir: filepath.Join(dataDir, "logs"), NodeExe: nodeExe})
			if fail {
				if err == nil || !strings.Contains(err.Error(), "synthetic migration failure") {
					t.Fatalf("expected migration error, got %v", err)
				}
			} else {
				if err != nil {
					t.Fatal(err)
				}
				if _, err := os.Stat(filepath.Join(dataDir, "timing-called")); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func TestShouldTerminateProcessPath(t *testing.T) {
	dir := `C:\Users\Test\AppData\Local\Programs\MicrosoftRewardsAssistant`
	cases := []struct {
		exe  string
		want bool
	}{
		{dir + `\MicrosoftRewardsTray.exe`, true},
		{dir + `\node\node.exe`, true},
		{dir + `\browsers\chromium-1248\chrome-win64\chrome.exe`, true},
		{dir + `\browsers\chromium_headless_shell-1248\chrome-headless-shell-win64\chrome-headless-shell.exe`, true},
		{dir + `\unins000.exe`, false},
		{`C:\Program Files\nodejs\node.exe`, false},
		{`C:\Program Files\Google\Chrome\Application\chrome.exe`, false},
	}
	for _, tc := range cases {
		if got := shouldTerminateProcessPath(dir, tc.exe); got != tc.want {
			t.Fatalf("shouldTerminateProcessPath(%q) = %v, want %v", tc.exe, got, tc.want)
		}
	}
}

func TestEmbeddedIconsAndLockedThreadMessageLoop(t *testing.T) {
	hInst := getModuleHandle()
	for _, id := range []uint16{iconIDIdle, iconIDRunning, iconIDAlert} {
		hIcon := loadIconResource(hInst, id)
		if hIcon == 0 {
			t.Fatalf("loadIconResource(%d) returned 0", id)
		}
	}

	errCh := make(chan error, 1)
	readyHwnd := make(chan uintptr, 1)
	refreshed := make(chan bool, 1)

	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		app := &appController{
			hInst:    hInst,
			botState: "idle",
			apiReady: false,
			port:     8890,
		}
		app.icons.idle = loadIconResource(hInst, iconIDIdle)
		app.icons.running = loadIconResource(hInst, iconIDRunning)
		app.icons.alert = loadIconResource(hInst, iconIDAlert)
		app.wmActivate = registerWindowMsg(activateMsgStr)
		app.wmShutdown = registerWindowMsg(shutdownMsgStr)
		app.wmTaskbarCreated = registerWindowMsg("TaskbarCreated")
		globalApp = app
		defer func() { globalApp = nil }()

		if _, tip := app.desiredIconAndTip(); !strings.Contains(tip, "正在启动后台服务") {
			errCh <- fmt.Errorf("expected startup tooltip, got %q", tip)
			return
		}
		if err := app.createHiddenWindow(); err != nil {
			errCh <- err
			return
		}
		app.addTrayIcon()
		defer app.removeTrayIcon()
		readyHwnd <- app.hwnd

		var m msg
		for {
			ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
			if int32(ret) <= 0 {
				break
			}
			isRefresh := m.Message == wmTrayRefresh
			_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
			_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
			if isRefresh {
				select {
				case refreshed <- app.readyLogged:
				default:
				}
			}
		}
		errCh <- nil
	}()

	var hwnd uintptr
	select {
	case err := <-errCh:
		t.Fatalf("window thread exited early: %v", err)
	case hwnd = <-readyHwnd:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for hidden window")
	}

	clsPtr := utf16Ptr(windowClass)
	found, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(clsPtr)), 0)
	runtime.KeepAlive(clsPtr)
	if found != hwnd {
		_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
		t.Fatalf("FindWindowW(%q, 0) = %d, want %d", windowClass, found, hwnd)
	}

	globalApp.mu.Lock()
	globalApp.apiReady = true
	_, readyTip := func() (uintptr, string) {
		globalApp.mu.Unlock()
		defer globalApp.mu.Lock()
		return globalApp.desiredIconAndTip()
	}()
	globalApp.mu.Unlock()
	if !strings.Contains(readyTip, "空闲 (:8890)") {
		_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
		t.Fatalf("expected idle tooltip after apiReady, got %q", readyTip)
	}

	_, _, _ = procPostMessageW.Call(hwnd, wmTrayRefresh, 0, 0)
	select {
	case logged := <-refreshed:
		if !logged {
			_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
			t.Fatal("wndProc did not run updateTrayIcon to mark readyLogged=true")
		}
	case <-time.After(3 * time.Second):
		_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
		t.Fatal("wmTrayRefresh was not received by message loop")
	}

	_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("message loop returned error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("message loop did not exit on wmClose")
	}
}
