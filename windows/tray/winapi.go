//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	advapi32 = syscall.NewLazyDLL("advapi32.dll")

	procCreateMutexW            = kernel32.NewProc("CreateMutexW")
	procCreateJobObjectW        = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObj   = kernel32.NewProc("AssignProcessToJobObject")
	procGetModuleHandleW        = kernel32.NewProc("GetModuleHandleW")
	procCreateToolhelp32Snap    = kernel32.NewProc("CreateToolhelp32Snapshot")
	procProcess32FirstW         = kernel32.NewProc("Process32FirstW")
	procProcess32NextW          = kernel32.NewProc("Process32NextW")
	procQueryFullProcImageNameW = kernel32.NewProc("QueryFullProcessImageNameW")

	procRegisterClassExW       = user32.NewProc("RegisterClassExW")
	procCreateWindowExW        = user32.NewProc("CreateWindowExW")
	procDefWindowProcW         = user32.NewProc("DefWindowProcW")
	procDestroyWindow          = user32.NewProc("DestroyWindow")
	procGetMessageW            = user32.NewProc("GetMessageW")
	procTranslateMessage       = user32.NewProc("TranslateMessage")
	procDispatchMessageW       = user32.NewProc("DispatchMessageW")
	procPostQuitMessage        = user32.NewProc("PostQuitMessage")
	procPostMessageW           = user32.NewProc("PostMessageW")
	procFindWindowW            = user32.NewProc("FindWindowW")
	procRegisterWindowMessageW = user32.NewProc("RegisterWindowMessageW")
	procSetForegroundWindow    = user32.NewProc("SetForegroundWindow")
	procAllowSetForegroundWin  = user32.NewProc("AllowSetForegroundWindow")
	procGetCursorPos           = user32.NewProc("GetCursorPos")
	procLoadIconW              = user32.NewProc("LoadIconW")
	procLoadCursorW            = user32.NewProc("LoadCursorW")
	procCreatePopupMenu        = user32.NewProc("CreatePopupMenu")
	procDestroyMenu            = user32.NewProc("DestroyMenu")
	procAppendMenuW            = user32.NewProc("AppendMenuW")
	procSetMenuDefaultItem     = user32.NewProc("SetMenuDefaultItem")
	procTrackPopupMenuEx       = user32.NewProc("TrackPopupMenuEx")
	procMessageBoxW            = user32.NewProc("MessageBoxW")

	procShellNotifyIconW = shell32.NewProc("Shell_NotifyIconW")
	procShellExecuteW    = shell32.NewProc("ShellExecuteW")

	procRegOpenKeyExW     = advapi32.NewProc("RegOpenKeyExW")
	procRegCreateKeyExW   = advapi32.NewProc("RegCreateKeyExW")
	procRegSetValueExW    = advapi32.NewProc("RegSetValueExW")
	procRegDeleteValueW   = advapi32.NewProc("RegDeleteValueW")
	procRegQueryValueExW  = advapi32.NewProc("RegQueryValueExW")
	procRegCloseKey       = advapi32.NewProc("RegCloseKey")
)

const (
	wmNull           = 0x0000
	wmDestroy        = 0x0002
	wmClose          = 0x0010
	wmCommand        = 0x0111
	wmLButtonUp      = 0x0202
	wmLButtonDblClk  = 0x0203
	wmRButtonUp      = 0x0205
	wmContextMenu    = 0x007B
	wmApp            = 0x8000
	wmTrayCallback   = wmApp + 1
	wmTrayRefresh    = wmApp + 2
	ninSelect        = 0x0400
	ninKeySelect     = 0x0401
	ninBalloonClick  = 0x0405

	nimAdd        = 0x00000000
	nimModify     = 0x00000001
	nimDelete     = 0x00000002
	nimSetVersion = 0x00000004

	nifMessage = 0x00000001
	nifIcon    = 0x00000002
	nifTip     = 0x00000004
	nifInfo    = 0x00000010

	niifInfo    = 0x00000001
	niifWarning = 0x00000002
	niifError   = 0x00000003

	mfString    = 0x00000000
	mfChecked   = 0x00000008
	mfPopup     = 0x00000010
	mfSeparator = 0x00000800
	mfGrayed    = 0x00000001
	mfDisabled  = 0x00000002

	tpmRightAlign   = 0x0008
	tpmBottomAlign  = 0x0020
	tpmLeftButton   = 0x0000
	tpmReturnCmd    = 0x0100

	mbOK              = 0x00000000
	mbYesNo           = 0x00000004
	mbIconInformation = 0x00000040
	mbIconQuestion    = 0x00000020
	mbIconError       = 0x00000010
	idYes             = 6

	swShowNormal = 1

	idcArrow = 32512

	errorAlreadyExists = 183
	asfwAny            = ^uintptr(0)

	jobObjectExtendedLimitInfo    = 9
	jobObjectLimitKillOnJobClose  = 0x00002000

	hkeyCurrentUser = uintptr(0x80000001)
	keyRead         = 0x20019
	keyWrite        = 0x20006
	regSZ           = 1
)

type point struct {
	X int32
	Y int32
}

type msg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type wndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type guid struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

type notifyIconDataW struct {
	CbSize           uint32
	HWnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
	DwState          uint32
	DwStateMask      uint32
	SzInfo           [256]uint16
	UTimeoutVersion  uint32
	SzInfoTitle      [64]uint16
	DwInfoFlags      uint32
	GuidItem         guid
	HBalloonIcon     uintptr
}

type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectExtendedLimitInformation struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

func makeIntResource(id uint16) uintptr {
	return uintptr(id)
}

func utf16Ptr(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func copyUTF16(dst []uint16, s string) {
	u, _ := syscall.UTF16FromString(s)
	if len(u) > len(dst) {
		u = u[:len(dst)]
	}
	copy(dst, u)
	if len(dst) > 0 {
		dst[len(dst)-1] = 0
	}
}

func getModuleHandle() uintptr {
	r, _, _ := procGetModuleHandleW.Call(0)
	return r
}

func loadIconResource(hInst uintptr, id uint16) uintptr {
	r, _, _ := procLoadIconW.Call(hInst, makeIntResource(id))
	return r
}

func createSingleInstanceMutex(name string) (syscall.Handle, bool, error) {
	r, _, err := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(utf16Ptr(name))))
	if r == 0 {
		return 0, false, err
	}
	if err == syscall.Errno(errorAlreadyExists) {
		return syscall.Handle(r), true, nil
	}
	return syscall.Handle(r), false, nil
}

func createKillOnCloseJob() (syscall.Handle, error) {
	job, _, err := procCreateJobObjectW.Call(0, 0)
	if job == 0 {
		return 0, fmt.Errorf("CreateJobObjectW failed: %w", err)
	}
	var info jobObjectExtendedLimitInformation
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	ok, _, err := procSetInformationJobObject.Call(
		job,
		jobObjectExtendedLimitInfo,
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
	)
	if ok == 0 {
		_ = syscall.CloseHandle(syscall.Handle(job))
		return 0, fmt.Errorf("SetInformationJobObject failed: %w", err)
	}
	return syscall.Handle(job), nil
}

func assignPidToJob(job syscall.Handle, pid int) {
	if job == 0 || pid <= 0 {
		return
	}
	// PROCESS_SET_QUOTA (0x0100) | PROCESS_TERMINATE (0x0001)
	h, err := syscall.OpenProcess(0x0101, false, uint32(pid))
	if err != nil {
		return
	}
	defer syscall.CloseHandle(h)
	_, _, _ = procAssignProcessToJobObj.Call(uintptr(job), uintptr(h))
}

func shellOpen(target string) {
	_, _, _ = procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(utf16Ptr("open"))),
		uintptr(unsafe.Pointer(utf16Ptr(target))),
		0,
		0,
		swShowNormal,
	)
}

func showMessageBox(hwnd uintptr, title, text string, flags uint32) int {
	r, _, _ := procMessageBoxW.Call(
		hwnd,
		uintptr(unsafe.Pointer(utf16Ptr(text))),
		uintptr(unsafe.Pointer(utf16Ptr(title))),
		uintptr(flags),
	)
	return int(r)
}

const autostartRunKey = `Software\Microsoft\Windows\CurrentVersion\Run`
const autostartValueName = `MicrosoftRewardsAssistant`

func isAutostartEnabled() bool {
	var hKey uintptr
	r, _, _ := procRegOpenKeyExW.Call(
		hkeyCurrentUser,
		uintptr(unsafe.Pointer(utf16Ptr(autostartRunKey))),
		0,
		keyRead,
		uintptr(unsafe.Pointer(&hKey)),
	)
	if r != 0 {
		return false
	}
	defer procRegCloseKey.Call(hKey)

	var dataType, size uint32
	r, _, _ = procRegQueryValueExW.Call(
		hKey,
		uintptr(unsafe.Pointer(utf16Ptr(autostartValueName))),
		0,
		uintptr(unsafe.Pointer(&dataType)),
		0,
		uintptr(unsafe.Pointer(&size)),
	)
	return r == 0 && size > 2
}

func setAutostartEnabled(enable bool, exePath string) error {
	if enable {
		var hKey uintptr
		var disp uint32
		r, _, _ := procRegCreateKeyExW.Call(
			hkeyCurrentUser,
			uintptr(unsafe.Pointer(utf16Ptr(autostartRunKey))),
			0,
			0,
			0,
			keyWrite,
			0,
			uintptr(unsafe.Pointer(&hKey)),
			uintptr(unsafe.Pointer(&disp)),
		)
		if r != 0 {
			return fmt.Errorf("打开启动项注册表失败 (error %d)", r)
		}
		defer procRegCloseKey.Call(hKey)
		cmd := `"` + exePath + `"`
		u16, _ := syscall.UTF16FromString(cmd)
		r, _, _ = procRegSetValueExW.Call(
			hKey,
			uintptr(unsafe.Pointer(utf16Ptr(autostartValueName))),
			0,
			regSZ,
			uintptr(unsafe.Pointer(&u16[0])),
			uintptr(len(u16)*2),
		)
		if r != 0 {
			return fmt.Errorf("写入开机启动项失败 (error %d)", r)
		}
		return nil
	}

	var hKey uintptr
	r, _, _ := procRegOpenKeyExW.Call(
		hkeyCurrentUser,
		uintptr(unsafe.Pointer(utf16Ptr(autostartRunKey))),
		0,
		keyWrite,
		uintptr(unsafe.Pointer(&hKey)),
	)
	if r != 0 {
		return nil
	}
	defer procRegCloseKey.Call(hKey)
	_, _, _ = procRegDeleteValueW.Call(hKey, uintptr(unsafe.Pointer(utf16Ptr(autostartValueName))))
	return nil
}

type processEntry32W struct {
	DwSize              uint32
	CntUsage            uint32
	Th32ProcessID       uint32
	Th32DefaultHeapID   uintptr
	Th32ModuleID        uint32
	CntThreads          uint32
	Th32ParentProcessID uint32
	PcPriClassBase      int32
	DwFlags             uint32
	SzExeFile           [260]uint16
}

func shouldTerminateProcessPath(dir, exePath string) bool {
	if dir == "" || exePath == "" {
		return false
	}
	prefix := strings.ToLower(strings.TrimRight(dir, `\/`)) + `\`
	lower := strings.ToLower(exePath)
	if !strings.HasPrefix(lower, prefix) {
		return false
	}
	switch strings.ToLower(filepath.Base(lower)) {
	case "microsoftrewardstray.exe", "node.exe", "chrome.exe", "chrome-headless-shell.exe":
		return true
	default:
		return false
	}
}

func terminateProcessesInDir(dir string, selfPid uint32) {
	if dir == "" {
		return
	}
	const th32csSnapProcess = 0x00000002
	snap, _, _ := procCreateToolhelp32Snap.Call(th32csSnapProcess, 0)
	if snap == uintptr(syscall.InvalidHandle) || snap == 0 {
		return
	}
	defer syscall.CloseHandle(syscall.Handle(snap))

	var entry processEntry32W
	entry.DwSize = uint32(unsafe.Sizeof(entry))
	r, _, _ := procProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(&entry)))
	for r != 0 {
		pid := entry.Th32ProcessID
		if pid > 4 && pid != selfPid {
			// SYNCHRONIZE (0x00100000) | PROCESS_QUERY_LIMITED_INFORMATION (0x1000) | PROCESS_TERMINATE (0x0001)
			h, err := syscall.OpenProcess(0x00101001, false, pid)
			if err == nil {
				var buf [1024]uint16
				size := uint32(len(buf))
				ok, _, _ := procQueryFullProcImageNameW.Call(
					uintptr(h),
					0,
					uintptr(unsafe.Pointer(&buf[0])),
					uintptr(unsafe.Pointer(&size)),
				)
				if ok != 0 && size > 0 {
					exePath := syscall.UTF16ToString(buf[:size])
					if shouldTerminateProcessPath(dir, exePath) {
						if syscall.TerminateProcess(h, 1) == nil {
							_, _ = syscall.WaitForSingleObject(h, 3000)
						}
					}
				}
				_ = syscall.CloseHandle(h)
			}
		}
		entry.DwSize = uint32(unsafe.Sizeof(entry))
		r, _, _ = procProcess32NextW.Call(snap, uintptr(unsafe.Pointer(&entry)))
	}
}
