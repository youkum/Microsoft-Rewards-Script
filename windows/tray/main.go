//go:build windows

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	appTitle       = "Microsoft Rewards 助手"
	windowClass    = "MicrosoftRewardsTrayHiddenWindow"
	mutexName      = `Local\MicrosoftRewardsAssistantTray_Mutex`
	activateMsgStr = "MicrosoftRewardsAssistant_Activate"
	shutdownMsgStr = "MicrosoftRewardsAssistant_Shutdown"

	iconIDIdle    = 1
	iconIDRunning = 2
	iconIDAlert   = 3

	idmOpenWebUI      = 1001
	idmOpenBrowser    = 1002
	idmStartOrStop    = 1003
	idmNavDashboard   = 1010
	idmNavAccounts    = 1011
	idmNavPoints      = 1012
	idmNavLogs        = 1013
	idmNavSchedule    = 1014
	idmNavNotify      = 1015
	idmNavConfig      = 1016
	idmNavTools       = 1017
	idmToggleHeadless = 1020
	idmToggleAppWin   = 1021
	idmToggleStartup  = 1022
	idmRestartAPI     = 1030
	idmOpenDataDir    = 1031
	idmOpenLogsDir    = 1032
	idmAbout          = 1040
	idmExit           = 1099
)

type traySettings struct {
	OpenMode string `json:"openMode"` // "app" | "browser"
}

type apiReadyPayload struct {
	Host    string `json:"host"`
	Port    int    `json:"port"`
	PID     int    `json:"pid"`
	Version string `json:"version"`
	Auth    bool   `json:"auth"`
}

type apiStatusPayload struct {
	State  string `json:"state"`
	Prompt *struct {
		Question string `json:"question"`
	} `json:"prompt"`
	Run *struct {
		Collected     int `json:"collected"`
		AccountsSeen  int `json:"accountsSeen"`
		AccountsTotal int `json:"accountsTotal"`
		Live          *struct {
			CurrentAccount string `json:"currentAccount"`
		} `json:"live"`
	} `json:"run"`
	LastExit *struct {
		Code  *int   `json:"code"`
		Error string `json:"error"`
	} `json:"lastExit"`
}

type schedulePayload struct {
	Enabled bool   `json:"enabled"`
	Cron    string `json:"cron"`
}

type configPayload struct {
	Config struct {
		Headless bool `json:"headless"`
	} `json:"config"`
}

type pathsConfig struct {
	ExePath     string
	InstallDir  string
	AppDir      string
	NodeExe     string
	BrowsersDir string
	ChromeExe   string
	DataDir     string
	LogsDir     string
}

type appController struct {
	mu               sync.RWMutex
	hwnd             uintptr
	hInst            uintptr
	job              syscall.Handle
	paths            pathsConfig
	settings         traySettings
	port             int
	version          string
	authRequired     bool
	apiReady         bool
	botState         string // "idle" | "starting" | "running" | "stopping"
	currentAcct      string
	collected        int
	seenAccts        int
	totalAccts       int
	hasPrompt        bool
	promptText       string
	headless         bool
	schedEnabled     bool
	schedCron        string
	lastExitNotified bool
	promptNotified   bool
	shuttingDown     bool

	icons struct {
		idle    uintptr
		running uintptr
		alert   uintptr
	}
	wmActivate       uint32
	wmShutdown       uint32
	wmTaskbarCreated uint32
	lastLeftClick    time.Time
	menuOpen         bool

	apiCmd        *exec.Cmd
	apiCancel     context.CancelFunc
	sseCancel     context.CancelFunc
	httpClient    *http.Client
	trayAdded     bool
	addWarnLogged bool
	readyLogged   bool
	curIcon       uintptr
	logFile       *os.File
}

var globalApp *appController

func main() {
	// Win32 window ownership and GetMessageW message delivery are thread-affine.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	exePath, err := os.Executable()
	if err != nil {
		for _, arg := range os.Args[1:] {
			if arg == "--shutdown" {
				sendShutdownToRunningInstance("")
				return
			}
		}
		showMessageBox(0, appTitle, fmt.Sprintf("无法获取程序路径：%v", err), mbOK|mbIconError)
		return
	}
	exePath, _ = filepath.Abs(exePath)

	for _, arg := range os.Args[1:] {
		if arg == "--shutdown" {
			sendShutdownToRunningInstance(filepath.Dir(exePath))
			return
		}
	}

	mutex, exists, err := createSingleInstanceMutex(mutexName)
	if err == nil {
		defer syscall.CloseHandle(mutex)
	}
	if exists {
		existing, _, _ := procFindWindowW.Call(
			uintptr(unsafe.Pointer(utf16Ptr(windowClass))),
			0,
		)
		if existing != 0 {
			msgID, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16Ptr(activateMsgStr))))
			_, _, _ = procAllowSetForegroundWin.Call(asfwAny)
			_, _, _ = procPostMessageW.Call(existing, msgID, 0, 0)
		}
		return
	}

	paths := resolvePaths(exePath)
	if err := ensureDataDirInitialized(paths); err != nil {
		showMessageBox(0, appTitle, fmt.Sprintf("初始化数据目录失败：%v", err), mbOK|mbIconError)
		return
	}

	job, _ := createKillOnCloseJob()
	if job != 0 {
		defer syscall.CloseHandle(job)
	}

	app := &appController{
		hInst:      getModuleHandle(),
		job:        job,
		paths:      paths,
		settings:   loadTraySettings(paths.DataDir),
		version:    readAppVersion(paths.AppDir),
		botState:   "idle",
		httpClient: &http.Client{Timeout: 5 * time.Second},
	}
	globalApp = app
	app.openTrayLog()
	defer app.closeTrayLog()

	app.wmActivate = registerWindowMsg(activateMsgStr)
	app.wmShutdown = registerWindowMsg(shutdownMsgStr)
	app.wmTaskbarCreated = registerWindowMsg("TaskbarCreated")
	app.icons.idle = loadIconResource(app.hInst, iconIDIdle)
	app.icons.running = loadIconResource(app.hInst, iconIDRunning)
	app.icons.alert = loadIconResource(app.hInst, iconIDAlert)
	if app.icons.idle == 0 {
		app.writeLog("[tray] 警告：未能加载内置图标资源 ID=1")
	}

	if err := app.createHiddenWindow(); err != nil {
		showMessageBox(0, appTitle, fmt.Sprintf("创建托盘窗口失败：%v", err), mbOK|mbIconError)
		return
	}

	app.addTrayIcon()
	defer app.removeTrayIcon()

	go app.startSupervisorLoop()

	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}

	app.shutdownEverything()
}

func sendShutdownToRunningInstance(installDir string) {
	msgID, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16Ptr(shutdownMsgStr))))
	existing, _, _ := procFindWindowW.Call(
		uintptr(unsafe.Pointer(utf16Ptr(windowClass))),
		0,
	)
	if existing != 0 {
		if msgID != 0 {
			_, _, _ = procPostMessageW.Call(existing, msgID, 0, 0)
		} else {
			_, _, _ = procPostMessageW.Call(existing, wmClose, 0, 0)
		}
		for i := 0; i < 25; i++ {
			w, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(utf16Ptr(windowClass))), 0)
			if w == 0 {
				break
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	terminateProcessesInDir(installDir, uint32(os.Getpid()))
}

func registerWindowMsg(name string) uint32 {
	r, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16Ptr(name))))
	return uint32(r)
}

func resolvePaths(exePath string) pathsConfig {
	installDir := filepath.Dir(exePath)
	appDir := filepath.Join(installDir, "app")
	if _, err := os.Stat(filepath.Join(appDir, "package.json")); err != nil {
		// Dev fallback when tray exe sits in <repo>/tray
		parent := filepath.Dir(installDir)
		if _, err2 := os.Stat(filepath.Join(parent, "upstream-repo", "package.json")); err2 == nil {
			appDir = filepath.Join(parent, "upstream-repo")
		}
	}

	nodeExe := filepath.Join(installDir, "node", "node.exe")
	if _, err := os.Stat(nodeExe); err != nil {
		if p, err2 := exec.LookPath("node.exe"); err2 == nil {
			nodeExe = p
		}
	}

	browsersDir := filepath.Join(installDir, "browsers")
	if _, err := os.Stat(browsersDir); err != nil {
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			browsersDir = filepath.Join(local, "ms-playwright")
		}
	}

	chromeExe := findChromeExe(browsersDir)

	dataDir := os.Getenv("MRS_DATA_DIR")
	if dataDir == "" {
		if _, err := os.Stat(filepath.Join(installDir, "portable.flag")); err == nil {
			dataDir = filepath.Join(installDir, "data")
		} else {
			local := os.Getenv("LOCALAPPDATA")
			if local == "" {
				local, _ = os.UserConfigDir()
			}
			dataDir = filepath.Join(local, "MicrosoftRewardsAssistant")
		}
	}

	return pathsConfig{
		ExePath:     exePath,
		InstallDir:  installDir,
		AppDir:      appDir,
		NodeExe:     nodeExe,
		BrowsersDir: browsersDir,
		ChromeExe:   chromeExe,
		DataDir:     dataDir,
		LogsDir:     filepath.Join(dataDir, "logs"),
	}
}

func findChromeExe(browsersDir string) string {
	entries, err := os.ReadDir(browsersDir)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "chromium-") {
			continue
		}
		cand := filepath.Join(browsersDir, entry.Name(), "chrome-win64", "chrome.exe")
		if _, err := os.Stat(cand); err == nil {
			return cand
		}
	}
	return ""
}

func readAppVersion(appDir string) string {
	raw, err := os.ReadFile(filepath.Join(appDir, "package.json"))
	if err != nil {
		return "4.3.5"
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &pkg) == nil && pkg.Version != "" {
		return pkg.Version
	}
	return "4.3.5"
}

func ensureDataDirInitialized(p pathsConfig) error {
	for _, dir := range []string{
		p.DataDir,
		filepath.Join(p.DataDir, "config"),
		filepath.Join(p.DataDir, "sessions"),
		p.LogsDir,
		filepath.Join(p.DataDir, "diagnostics"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}

	envPath := filepath.Join(p.DataDir, ".env")
	if _, err := os.Stat(envPath); os.IsNotExist(err) {
		template := strings.Join([]string{
			"# Microsoft Rewards 助手环境配置（高级选项）",
			"# 账号请直接在控制面板 ->「账号管理」中添加与编辑，无需手动修改此文件。",
			"# 如需为本机管理面板设置登录密码，可取消以下两行注释并重启后台服务：",
			"# DASHBOARD_USERNAME=admin",
			"# DASHBOARD_PASSWORD=your_password",
			"",
		}, "\n")
		if err := os.WriteFile(envPath, []byte(template), 0o600); err != nil {
			return err
		}
	}

	cfgPath := filepath.Join(p.DataDir, "config.json")
	examplePath := filepath.Join(p.AppDir, "config.example.json")
	if _, err := os.Stat(cfgPath); os.IsNotExist(err) {
		if raw, err := os.ReadFile(examplePath); err == nil {
			if err := os.WriteFile(cfgPath, raw, 0o600); err != nil {
				return err
			}
		}
	} else {
		// Best-effort sync of newly added defaults on upgrade without touching existing user keys.
		syncScript := filepath.Join(p.AppDir, "dist", "util", "ConfigSync.js")
		if _, err := os.Stat(syncScript); err == nil {
			if _, err := os.Stat(examplePath); err == nil {
				cmd := exec.Command(p.NodeExe, syncScript, "sync", "--patch", "--config", cfgPath, "--example", examplePath)
				cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
				_ = cmd.Run()
			}
		}
	}
	timingScript := filepath.Join(p.AppDir, "scripts", "main", "windowsTiming.cjs")
	if _, err := os.Stat(timingScript); err == nil {
		cmd := exec.Command(p.NodeExe, timingScript, p.DataDir)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if output, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("Windows task timing update failed: %w: %s", err, strings.TrimSpace(string(output)))
		}
	}
	return nil
}

func loadTraySettings(dataDir string) traySettings {
	s := traySettings{OpenMode: "app"}
	raw, err := os.ReadFile(filepath.Join(dataDir, "tray-settings.json"))
	if err == nil {
		_ = json.Unmarshal(raw, &s)
	}
	if s.OpenMode != "app" && s.OpenMode != "browser" {
		s.OpenMode = "app"
	}
	return s
}

func saveTraySettings(dataDir string, s traySettings) {
	if data, err := json.MarshalIndent(s, "", "  "); err == nil {
		_ = os.WriteFile(filepath.Join(dataDir, "tray-settings.json"), data, 0o644)
	}
}

func (a *appController) openTrayLog() {
	logPath := filepath.Join(a.paths.LogsDir, "tray-service.log")
	if info, err := os.Stat(logPath); err == nil && info.Size() > 5*1024*1024 {
		_ = os.Remove(logPath + ".1")
		_ = os.Rename(logPath, logPath+".1")
	}
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err == nil {
		a.logFile = f
	}
}

func (a *appController) closeTrayLog() {
	if a.logFile != nil {
		_ = a.logFile.Close()
		a.logFile = nil
	}
}

func (a *appController) writeLog(line string) {
	if a.logFile == nil {
		return
	}
	ts := time.Now().Format("2006-01-02 15:04:05")
	_, _ = fmt.Fprintf(a.logFile, "[%s] %s\n", ts, strings.TrimRight(line, "\r\n"))
}

func pickFreePort(preferred int) int {
	for p := preferred; p <= preferred+20; p++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			_ = ln.Close()
			return p
		}
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err == nil {
		port := ln.Addr().(*net.TCPAddr).Port
		_ = ln.Close()
		return port
	}
	return preferred
}

func (a *appController) startSupervisorLoop() {
	failures := 0
	for {
		a.mu.RLock()
		shuttingDown := a.shuttingDown
		a.mu.RUnlock()
		if shuttingDown {
			return
		}

		exitErr := a.runAPIServerOnce()

		a.mu.RLock()
		shuttingDown = a.shuttingDown
		a.mu.RUnlock()
		if shuttingDown {
			return
		}

		failures++
		a.writeLog(fmt.Sprintf("[tray] API 服务异常退出 (%v)，准备重启 (第 %d 次)", exitErr, failures))
		a.mu.Lock()
		a.apiReady = false
		a.botState = "idle"
		a.mu.Unlock()
		a.postTrayRefresh()

		wait := 2 * time.Second
		if failures >= 3 {
			wait = 10 * time.Second
		}
		time.Sleep(wait)
	}
}

func (a *appController) runAPIServerOnce() error {
	port := pickFreePort(8890)
	serverJS := filepath.Join(a.paths.AppDir, "scripts", "api", "server.js")

	ctx, cancel := context.WithCancel(context.Background())
	a.mu.Lock()
	a.apiCancel = cancel
	a.port = port
	a.apiReady = false
	a.mu.Unlock()

	cmd := exec.CommandContext(ctx, a.paths.NodeExe, serverJS, "--host", "127.0.0.1", "--port", fmt.Sprintf("%d", port))
	cmd.Dir = a.paths.DataDir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Env = append(os.Environ(),
		"MRS_APP_DIR="+a.paths.AppDir,
		"MRS_DATA_DIR="+a.paths.DataDir,
		"PLAYWRIGHT_BROWSERS_PATH="+a.paths.BrowsersDir,
		"API_HOST=127.0.0.1",
		fmt.Sprintf("API_PORT=%d", port),
		"API_ALLOW_ACCOUNT_WRITE=true",
		"API_ALLOW_CONFIG_WRITE=true",
		"API_ALLOW_CONFIG_REVEAL=true",
		"API_ALLOW_SCHEDULE_WRITE=true",
		"MRS_ALLOW_LOCAL_OPEN_REVEAL=true",
		"NODE_ENV=production",
	)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return err
	}

	a.writeLog(fmt.Sprintf("[tray] 启动后台服务: %s %s (port=%d)", a.paths.NodeExe, serverJS, port))
	if err := cmd.Start(); err != nil {
		cancel()
		return err
	}

	assignPidToJob(a.job, cmd.Process.Pid)

	a.mu.Lock()
	a.apiCmd = cmd
	a.mu.Unlock()

	// Fallback health probe in case stdout __API_READY__ is delayed or buffered.
	go func(probeCtx context.Context, probePort int) {
		for i := 0; i < 30; i++ {
			select {
			case <-probeCtx.Done():
				return
			case <-time.After(500 * time.Millisecond):
			}
			a.mu.RLock()
			alreadyReady := a.apiReady
			a.mu.RUnlock()
			if alreadyReady {
				return
			}
			resp, err := a.httpClient.Get(fmt.Sprintf("http://127.0.0.1:%d/health", probePort))
			if err == nil {
				var h struct {
					OK   bool `json:"ok"`
					Auth bool `json:"authRequired"`
				}
				body, _ := io.ReadAll(resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode == 200 && json.Unmarshal(body, &h) == nil && h.OK {
					a.mu.Lock()
					if !a.apiReady {
						a.port = probePort
						a.authRequired = h.Auth
						a.apiReady = true
					}
					a.mu.Unlock()
					a.postTrayRefresh()
					a.startStatusSync()
					return
				}
			}
		}
	}(ctx, port)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			a.writeLog(line)
			if strings.HasPrefix(line, "__API_READY__ ") {
				var ready apiReadyPayload
				if json.Unmarshal([]byte(strings.TrimPrefix(line, "__API_READY__ ")), &ready) == nil {
					a.mu.Lock()
					a.port = ready.Port
					a.authRequired = ready.Auth
					if ready.Version != "" {
						a.version = ready.Version
					}
					a.apiReady = true
					a.mu.Unlock()
					a.postTrayRefresh()
					a.startStatusSync()
				}
			}
		}
	}()
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			a.writeLog("[stderr] " + sc.Text())
		}
	}()

	err = cmd.Wait()
	wg.Wait()
	a.stopStatusSync()
	cancel()
	return err
}

func (a *appController) stopStatusSync() {
	a.mu.Lock()
	if a.sseCancel != nil {
		a.sseCancel()
		a.sseCancel = nil
	}
	a.mu.Unlock()
}

func (a *appController) startStatusSync() {
	a.stopStatusSync()
	ctx, cancel := context.WithCancel(context.Background())
	a.mu.Lock()
	a.sseCancel = cancel
	authRequired := a.authRequired
	a.mu.Unlock()

	go func() {
		a.refreshMeta()
		if authRequired {
			a.pollHealthLoop(ctx)
			return
		}
		a.sseListenLoop(ctx)
	}()
}

func (a *appController) baseURL() string {
	a.mu.RLock()
	p := a.port
	a.mu.RUnlock()
	if p <= 0 {
		p = 8890
	}
	return fmt.Sprintf("http://127.0.0.1:%d", p)
}

func (a *appController) refreshMeta() {
	a.mu.RLock()
	authReq := a.authRequired
	ready := a.apiReady
	a.mu.RUnlock()
	if !ready || authReq {
		return
	}

	if body, err := a.apiGet("/config"); err == nil {
		var cfg configPayload
		if json.Unmarshal(body, &cfg) == nil {
			a.mu.Lock()
			a.headless = cfg.Config.Headless
			a.mu.Unlock()
		}
	}
	if body, err := a.apiGet("/schedule"); err == nil {
		var sch schedulePayload
		if json.Unmarshal(body, &sch) == nil {
			a.mu.Lock()
			a.schedEnabled = sch.Enabled
			a.schedCron = sch.Cron
			a.mu.Unlock()
		}
	}
	a.postTrayRefresh()
}

func (a *appController) pollHealthLoop(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		if body, err := a.apiGet("/health"); err == nil {
			var h struct {
				State string `json:"state"`
			}
			if json.Unmarshal(body, &h) == nil && h.State != "" {
				a.mu.Lock()
				a.botState = h.State
				a.mu.Unlock()
				a.postTrayRefresh()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *appController) sseListenLoop(ctx context.Context) {
	client := &http.Client{}
	for {
		if ctx.Err() != nil {
			return
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.baseURL()+"/events?replay=0", nil)
		if err != nil {
			return
		}
		resp, err := client.Do(req)
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
				continue
			}
		}

		a.readSSEStream(resp.Body)
		_ = resp.Body.Close()

		select {
		case <-ctx.Done():
			return
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

func (a *appController) readSSEStream(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 32*1024), 512*1024)
	eventType := ""
	var dataBuf strings.Builder

	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			if (eventType == "hello" || eventType == "status") && dataBuf.Len() > 0 {
				var st apiStatusPayload
				if json.Unmarshal([]byte(dataBuf.String()), &st) == nil {
					a.handleStatusEvent(&st)
				}
			}
			eventType = ""
			dataBuf.Reset()
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "event:") {
			eventType = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		} else if strings.HasPrefix(line, "data:") {
			if dataBuf.Len() > 0 {
				dataBuf.WriteByte('\n')
			}
			dataBuf.WriteString(strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
}

func (a *appController) handleStatusEvent(st *apiStatusPayload) {
	var notifyTitle, notifyBody string
	var notifyFlag uint32

	a.mu.Lock()
	prevState := a.botState
	a.botState = st.State
	if a.botState == "" {
		a.botState = "idle"
	}
	if st.Run != nil {
		a.collected = st.Run.Collected
		a.seenAccts = st.Run.AccountsSeen
		a.totalAccts = st.Run.AccountsTotal
		if st.Run.Live != nil {
			a.currentAcct = st.Run.Live.CurrentAccount
		}
	}
	if a.botState == "idle" {
		a.currentAcct = ""
	}
	if st.Prompt != nil {
		a.hasPrompt = true
		a.promptText = st.Prompt.Question
		if !a.promptNotified {
			a.promptNotified = true
			notifyTitle = "需要完成安全验证"
			notifyBody = st.Prompt.Question + "\n点击此通知打开实时日志页输入验证码"
			notifyFlag = niifWarning
		}
	} else {
		a.hasPrompt = false
		a.promptText = ""
		a.promptNotified = false
	}

	if prevState != "idle" && a.botState == "idle" && !a.lastExitNotified {
		a.lastExitNotified = true
		if st.LastExit != nil && st.LastExit.Code != nil && *st.LastExit.Code == 0 {
			notifyTitle = "积分任务已完成"
			notifyBody = fmt.Sprintf("本次共获得 +%d 积分（完成 %d/%d 个账号）", a.collected, a.seenAccts, a.totalAccts)
			notifyFlag = niifInfo
		} else {
			notifyTitle = "积分任务已结束（存在异常）"
			notifyBody = "请打开实时日志或错误诊断页面查看详情"
			notifyFlag = niifError
		}
	} else if a.botState != "idle" {
		a.lastExitNotified = false
	}
	a.mu.Unlock()

	a.postTrayRefresh()
	if notifyTitle != "" {
		a.showBalloon(notifyTitle, notifyBody, notifyFlag)
	}
}

func (a *appController) apiGet(path string) ([]byte, error) {
	resp, err := a.httpClient.Get(a.baseURL() + path)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		return body, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, err
}

func (a *appController) apiRequest(method, path string, payload any) ([]byte, error) {
	var bodyReader io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, a.baseURL()+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	resp, err := a.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		var errObj struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(body, &errObj) == nil && errObj.Error != "" {
			return body, fmt.Errorf("%s", errObj.Error)
		}
		return body, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, err
}

func (a *appController) openWebUI(hash string, forceBrowser bool) {
	a.mu.RLock()
	ready := a.apiReady
	openMode := a.settings.OpenMode
	chromeExe := a.paths.ChromeExe
	dataDir := a.paths.DataDir
	a.mu.RUnlock()

	if !ready {
		a.showBalloon(appTitle, "后台服务正在启动中，请稍候 1-2 秒再试。", niifInfo)
		return
	}

	targetURL := a.baseURL() + "/"
	if hash != "" {
		targetURL += hash
	}

	if !forceBrowser && openMode == "app" && chromeExe != "" {
		uiProfile := filepath.Join(dataDir, "ui-profile")
		_ = os.MkdirAll(uiProfile, 0o755)
		cmd := exec.Command(
			chromeExe,
			"--app="+targetURL,
			"--user-data-dir="+uiProfile,
			"--window-size=1280,840",
			"--no-first-run",
			"--no-default-browser-check",
		)
		if err := cmd.Start(); err == nil {
			assignPidToJob(a.job, cmd.Process.Pid)
			go func() { _ = cmd.Wait() }()
			return
		}
	}

	shellOpen(targetURL)
}

func (a *appController) createHiddenWindow() error {
	clsName := utf16Ptr(windowClass)
	winTitle := utf16Ptr(appTitle)
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	cls := wndClassExW{
		CbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		LpfnWndProc:   syscall.NewCallback(wndProc),
		HInstance:     a.hInst,
		HIcon:         a.icons.idle,
		HCursor:       cursor,
		HIconSm:       a.icons.idle,
		LpszClassName: clsName,
	}
	atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&cls)))
	runtime.KeepAlive(clsName)
	if atom == 0 {
		return fmt.Errorf("RegisterClassExW: %w", err)
	}

	hwnd, _, err := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(clsName)),
		uintptr(unsafe.Pointer(winTitle)),
		0,
		0, 0, 0, 0,
		0, 0, a.hInst, 0,
	)
	runtime.KeepAlive(clsName)
	runtime.KeepAlive(winTitle)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowExW: %w", err)
	}
	a.hwnd = hwnd
	return nil
}

func wndProc(hwnd uintptr, message uint32, wParam, lParam uintptr) uintptr {
	app := globalApp
	if app != nil {
		switch message {
		case app.wmActivate:
			app.openWebUI("", false)
			return 0
		case app.wmShutdown:
			_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
			return 0
		case app.wmTaskbarCreated:
			if app.wmTaskbarCreated != 0 {
				app.addTrayIcon()
			}
			return 0
		}
	}

	switch message {
	case wmTrayCallback:
		ev := uint32(lParam) & 0xFFFF
		switch ev {
		case wmLButtonUp, wmLButtonDblClk, ninSelect, ninKeySelect:
			if app != nil && time.Since(app.lastLeftClick) > 400*time.Millisecond {
				app.lastLeftClick = time.Now()
				app.openWebUI("", false)
			}
		case wmRButtonUp, wmContextMenu:
			if app != nil && !app.menuOpen {
				app.menuOpen = true
				app.showContextMenu()
				app.menuOpen = false
			}
		case ninBalloonClick:
			if app != nil {
				app.mu.RLock()
				hasPrompt := app.hasPrompt
				app.mu.RUnlock()
				if hasPrompt {
					app.openWebUI("#/logs", false)
				} else {
					app.openWebUI("#/dashboard", false)
				}
			}
		}
		return 0
	case wmTrayRefresh:
		if app != nil {
			app.updateTrayIcon()
		}
		return 0
	case wmCommand:
		if app != nil {
			app.handleMenuCommand(uint32(wParam & 0xFFFF))
		}
		return 0
	case wmClose:
		_, _, _ = procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		_, _, _ = procPostQuitMessage.Call(0)
		return 0
	}

	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(message), wParam, lParam)
	return ret
}

func (a *appController) desiredIconAndTip() (uintptr, string) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	if !a.apiReady {
		return a.icons.idle, appTitle + " - 正在启动后台服务…"
	}
	if a.hasPrompt {
		return a.icons.alert, appTitle + " - 需要安全验证！点击处理"
	}
	switch a.botState {
	case "running", "starting":
		if a.currentAcct != "" {
			return a.icons.running, fmt.Sprintf("%s - 运行中: %s (+%d 分)", appTitle, a.currentAcct, a.collected)
		}
		return a.icons.running, fmt.Sprintf("%s - 正在运行任务 (+%d 分)", appTitle, a.collected)
	case "stopping":
		return a.icons.alert, appTitle + " - 正在停止任务…"
	default:
		if a.schedEnabled && a.schedCron != "" {
			return a.icons.idle, fmt.Sprintf("%s - 空闲 | 定时: %s (:%d)", appTitle, a.schedCron, a.port)
		}
		return a.icons.idle, fmt.Sprintf("%s - 空闲 (:%d)", appTitle, a.port)
	}
}

func newNotifyIconData(hwnd, icon uintptr, flags uint32, tip string) notifyIconDataW {
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = hwnd
	nid.UID = 1
	nid.UFlags = flags
	nid.HIcon = icon
	copyUTF16(nid.SzTip[:], tip)
	return nid
}

func (a *appController) logReadyStateIfNeeded(tip string) {
	a.mu.RLock()
	ready := a.apiReady
	a.mu.RUnlock()
	if ready && !a.readyLogged {
		a.readyLogged = true
		a.writeLog("[tray] 托盘状态已就绪: " + tip)
	}
}

func (a *appController) addTrayIcon() {
	if a.hwnd == 0 {
		return
	}
	icon, tip := a.desiredIconAndTip()
	nid := newNotifyIconData(a.hwnd, icon, nifMessage|nifIcon|nifTip, tip)
	nid.UCallbackMessage = wmTrayCallback

	ret, _, err := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
	a.curIcon = icon
	if ret == 0 {
		if !a.addWarnLogged {
			a.addWarnLogged = true
			a.writeLog(fmt.Sprintf("[tray] 警告：Shell_NotifyIconW(NIM_ADD) 失败: %v", err))
		}
		a.trayAdded = false
		return
	}
	a.trayAdded = true
	a.addWarnLogged = false
	a.logReadyStateIfNeeded(tip)
}

func (a *appController) updateTrayIcon() {
	if a.hwnd == 0 {
		return
	}
	icon, tip := a.desiredIconAndTip()
	a.curIcon = icon
	a.logReadyStateIfNeeded(tip)
	if !a.trayAdded {
		// Retry registration cleanly if Explorer taskbar was unavailable at startup.
		a.addTrayIcon()
		return
	}
	nid := newNotifyIconData(a.hwnd, icon, nifIcon|nifTip, tip)

	ret, _, err := procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
	if ret == 0 {
		a.writeLog(fmt.Sprintf("[tray] 警告：Shell_NotifyIconW(NIM_MODIFY) 失败: %v", err))
		a.trayAdded = false
		a.addTrayIcon()
	}
}

func (a *appController) showBalloon(title, body string, infoFlag uint32) {
	if a.hwnd == 0 {
		return
	}
	if !a.trayAdded {
		a.addTrayIcon()
	}
	if !a.trayAdded {
		return
	}
	icon, tip := a.desiredIconAndTip()
	nid := newNotifyIconData(a.hwnd, icon, nifIcon|nifTip|nifInfo, tip)
	nid.DwInfoFlags = infoFlag
	copyUTF16(nid.SzInfoTitle[:], title)
	copyUTF16(nid.SzInfo[:], body)

	_, _, _ = procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
}

func (a *appController) removeTrayIcon() {
	if !a.trayAdded || a.hwnd == 0 {
		return
	}
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = a.hwnd
	nid.UID = 1
	_, _, _ = procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
	a.trayAdded = false
}

func (a *appController) postTrayRefresh() {
	if a.hwnd != 0 {
		_, _, _ = procPostMessageW.Call(a.hwnd, wmTrayRefresh, 0, 0)
	}
}

func appendMenuItem(hMenu uintptr, flags uint32, id uintptr, text string) {
	if flags&mfSeparator != 0 {
		_, _, _ = procAppendMenuW.Call(hMenu, uintptr(flags), id, 0)
		return
	}
	p := utf16Ptr(text)
	_, _, _ = procAppendMenuW.Call(
		hMenu,
		uintptr(flags),
		id,
		uintptr(unsafe.Pointer(p)),
	)
	runtime.KeepAlive(p)
}

func (a *appController) showContextMenu() {
	// Refresh latest config/schedule on background before or after; keep menu instant!
	go a.refreshMeta()

	hMenu, _, _ := procCreatePopupMenu.Call()
	if hMenu == 0 {
		return
	}
	defer procDestroyMenu.Call(hMenu)

	a.mu.RLock()
	ready := a.apiReady
	port := a.port
	ver := a.version
	botState := a.botState
	acct := a.currentAcct
	collected := a.collected
	headless := a.headless
	openMode := a.settings.OpenMode
	schedEnabled := a.schedEnabled
	schedCron := a.schedCron
	hasPrompt := a.hasPrompt
	a.mu.RUnlock()

	statusLine := "状态：正在启动后台服务…"
	if ready {
		switch {
		case hasPrompt:
			statusLine = "状态：⚠ 等待安全验证输入"
		case botState == "running" || botState == "starting":
			if acct != "" {
				statusLine = fmt.Sprintf("状态：▶ 运行中 (%s · +%d分)", acct, collected)
			} else {
				statusLine = fmt.Sprintf("状态：▶ 运行中 (+%d分)", collected)
			}
		case botState == "stopping":
			statusLine = "状态：正在停止…"
		default:
			if schedEnabled && schedCron != "" {
				statusLine = fmt.Sprintf("状态：● 空闲 | 定时 %s", schedCron)
			} else {
				statusLine = fmt.Sprintf("状态：● 空闲 (端口 %d)", port)
			}
		}
	}

	appendMenuItem(hMenu, mfString|mfDisabled|mfGrayed, 0, fmt.Sprintf("%s v%s", appTitle, ver))
	appendMenuItem(hMenu, mfString|mfDisabled|mfGrayed, 0, statusLine)
	appendMenuItem(hMenu, mfSeparator, 0, "")

	appendMenuItem(hMenu, mfString, idmOpenWebUI, "打开管理控制台")
	_, _, _ = procSetMenuDefaultItem.Call(hMenu, idmOpenWebUI, 0)
	appendMenuItem(hMenu, mfString, idmOpenBrowser, "在系统默认浏览器中打开")

	if botState == "idle" {
		flag := uint32(mfString)
		if !ready {
			flag |= mfDisabled | mfGrayed
		}
		appendMenuItem(hMenu, flag, idmStartOrStop, "立即运行全部账号")
	} else {
		flag := uint32(mfString)
		if botState == "stopping" {
			flag |= mfDisabled | mfGrayed
		}
		appendMenuItem(hMenu, flag, idmStartOrStop, "停止当前任务")
	}

	// Quick navigation submenu
	navMenu, _, _ := procCreatePopupMenu.Call()
	if navMenu != 0 {
		appendMenuItem(navMenu, mfString, idmNavDashboard, "运行总览")
		appendMenuItem(navMenu, mfString, idmNavAccounts, "账号与代理管理")
		appendMenuItem(navMenu, mfString, idmNavPoints, "积分历史与趋势")
		appendMenuItem(navMenu, mfString, idmNavLogs, "实时日志与验证码输入")
		appendMenuItem(navMenu, mfString, idmNavSchedule, "定时调度设置")
		appendMenuItem(navMenu, mfString, idmNavNotify, "微信推送与目标配置")
		appendMenuItem(navMenu, mfString, idmNavConfig, "任务开关与行为配置")
		appendMenuItem(navMenu, mfString, idmNavTools, "登录会话与错误诊断")
		appendMenuItem(hMenu, mfPopup, navMenu, "快速跳转")
	}

	appendMenuItem(hMenu, mfSeparator, 0, "")

	// Preferences submenu
	prefMenu, _, _ := procCreatePopupMenu.Call()
	if prefMenu != 0 {
		hlFlag := uint32(mfString)
		if headless {
			hlFlag |= mfChecked
		}
		if !ready {
			hlFlag |= mfDisabled | mfGrayed
		}
		appendMenuItem(prefMenu, hlFlag, idmToggleHeadless, "后台静默运行（无头模式）")

		appFlag := uint32(mfString)
		if openMode == "app" {
			appFlag |= mfChecked
		}
		appendMenuItem(prefMenu, appFlag, idmToggleAppWin, "使用独立桌面窗口打开控制台")

		autoFlag := uint32(mfString)
		if isAutostartEnabled() {
			autoFlag |= mfChecked
		}
		appendMenuItem(prefMenu, autoFlag, idmToggleStartup, "开机自动启动托盘")

		appendMenuItem(hMenu, mfPopup, prefMenu, "运行模式与偏好")
	}

	appendMenuItem(hMenu, mfSeparator, 0, "")
	appendMenuItem(hMenu, mfString, idmRestartAPI, "重启后台服务")
	appendMenuItem(hMenu, mfString, idmOpenDataDir, "打开配置与数据目录")
	appendMenuItem(hMenu, mfString, idmOpenLogsDir, "打开日志目录")
	appendMenuItem(hMenu, mfSeparator, 0, "")
	appendMenuItem(hMenu, mfString, idmAbout, "关于程序...")
	appendMenuItem(hMenu, mfString, idmExit, "退出程序")

	var pt point
	_, _, _ = procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	_, _, _ = procSetForegroundWindow.Call(a.hwnd)
	cmdID, _, _ := procTrackPopupMenuEx.Call(
		hMenu,
		tpmRightAlign|tpmBottomAlign|tpmLeftButton|tpmReturnCmd,
		uintptr(pt.X),
		uintptr(pt.Y),
		a.hwnd,
		0,
	)
	_, _, _ = procPostMessageW.Call(a.hwnd, wmNull, 0, 0)
	if cmdID != 0 {
		a.handleMenuCommand(uint32(cmdID))
	}
}

func (a *appController) handleMenuCommand(id uint32) {
	switch id {
	case idmOpenWebUI:
		a.openWebUI("", false)
	case idmOpenBrowser:
		a.openWebUI("", true)
	case idmNavDashboard:
		a.openWebUI("#/dashboard", false)
	case idmNavAccounts:
		a.openWebUI("#/accounts", false)
	case idmNavPoints:
		a.openWebUI("#/points", false)
	case idmNavLogs:
		a.openWebUI("#/logs", false)
	case idmNavSchedule:
		a.openWebUI("#/schedule", false)
	case idmNavNotify:
		a.openWebUI("#/notifications", false)
	case idmNavConfig:
		a.openWebUI("#/config", false)
	case idmNavTools:
		a.openWebUI("#/tools", false)

	case idmStartOrStop:
		go a.toggleStartStop()

	case idmToggleHeadless:
		go a.toggleHeadlessMode()

	case idmToggleAppWin:
		a.mu.Lock()
		if a.settings.OpenMode == "app" {
			a.settings.OpenMode = "browser"
		} else {
			a.settings.OpenMode = "app"
		}
		saveTraySettings(a.paths.DataDir, a.settings)
		a.mu.Unlock()

	case idmToggleStartup:
		next := !isAutostartEnabled()
		if err := setAutostartEnabled(next, a.paths.ExePath); err != nil {
			showMessageBox(a.hwnd, appTitle, err.Error(), mbOK|mbIconError)
		}

	case idmRestartAPI:
		go a.restartAPIServer()

	case idmOpenDataDir:
		shellOpen(a.paths.DataDir)

	case idmOpenLogsDir:
		shellOpen(a.paths.LogsDir)

	case idmAbout:
		a.mu.RLock()
		ver := a.version
		port := a.port
		a.mu.RUnlock()
		msgText := fmt.Sprintf(
			"%s v%s\n\n基于 youkum/Microsoft-Rewards-Script (V4-china) 打包\n控制面板地址：http://127.0.0.1:%d\n安装目录：%s\n数据目录：%s",
			appTitle, ver, port, a.paths.InstallDir, a.paths.DataDir,
		)
		showMessageBox(a.hwnd, "关于 "+appTitle, msgText, mbOK|mbIconInformation)

	case idmExit:
		a.mu.RLock()
		running := a.botState != "idle"
		a.mu.RUnlock()
		if running {
			res := showMessageBox(
				a.hwnd,
				appTitle,
				"当前仍有积分任务正在运行，确定要停止任务并退出程序吗？",
				mbYesNo|mbIconQuestion,
			)
			if res != idYes {
				return
			}
		}
		_, _, _ = procPostMessageW.Call(a.hwnd, wmClose, 0, 0)
	}
}

func (a *appController) toggleStartStop() {
	a.mu.RLock()
	state := a.botState
	authReq := a.authRequired
	a.mu.RUnlock()

	if authReq {
		a.openWebUI("#/dashboard", false)
		return
	}

	if state == "idle" {
		if _, err := a.apiRequest(http.MethodPost, "/start", map[string]any{}); err != nil {
			a.showBalloon("启动任务失败", err.Error(), niifError)
		} else {
			a.showBalloon(appTitle, "已开始执行所有已配置账号的积分任务", niifInfo)
		}
	} else {
		if _, err := a.apiRequest(http.MethodPost, "/stop", map[string]any{"force": false}); err != nil {
			a.showBalloon("停止任务失败", err.Error(), niifError)
		}
	}
}

func (a *appController) toggleHeadlessMode() {
	a.mu.RLock()
	next := !a.headless
	authReq := a.authRequired
	a.mu.RUnlock()

	if authReq {
		a.openWebUI("#/config", false)
		return
	}

	if _, err := a.apiRequest(http.MethodPatch, "/config", map[string]any{"headless": next}); err != nil {
		a.showBalloon("修改运行模式失败", err.Error(), niifError)
		return
	}
	a.mu.Lock()
	a.headless = next
	a.mu.Unlock()
	if next {
		a.showBalloon(appTitle, "已切换为「后台静默运行」（无头模式，下次任务生效）", niifInfo)
	} else {
		a.showBalloon(appTitle, "已切换为「显示浏览器窗口」（下次任务生效）", niifInfo)
	}
}

func (a *appController) restartAPIServer() {
	a.stopStatusSync()
	a.mu.RLock()
	ready := a.apiReady
	cancel := a.apiCancel
	a.mu.RUnlock()
	if ready {
		_, _ = a.apiRequest(http.MethodPost, "/shutdown", map[string]any{"force": false})
	} else if cancel != nil {
		cancel()
	}
}

func (a *appController) shutdownEverything() {
	a.mu.Lock()
	if a.shuttingDown {
		a.mu.Unlock()
		return
	}
	a.shuttingDown = true
	ready := a.apiReady
	cancel := a.apiCancel
	cmd := a.apiCmd
	a.mu.Unlock()

	a.stopStatusSync()
	if ready {
		_, _ = a.apiRequest(http.MethodPost, "/shutdown", map[string]any{"force": true})
		// Give Node API server a brief window to close DB/history cleanly.
		for i := 0; i < 20; i++ {
			if cmd != nil && cmd.ProcessState != nil && cmd.ProcessState.Exited() {
				break
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	if cancel != nil {
		cancel()
	}
}
