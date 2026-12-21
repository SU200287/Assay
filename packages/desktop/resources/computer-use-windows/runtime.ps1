# Vendored from Orca (https://github.com/stablyai/orca)
#   native/computer-use-windows/runtime.ps1
#   Source commit: ace7ed90b5633aabc15ff05888d9e8db6d760c99 (Orca 1.4.259)
#
# Modified for Workbench/Assay: the provider name and user-facing messages no longer carry Orca's
# brand; behavior, actions and safety rules are unchanged.
#
# MIT License
#
# Copyright (c) 2026 Lovecast Inc.
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

param(
    [Parameter(Position = 0)]
    [string]$OperationPath,
    # Serve mode emits the Add-Type P/Invoke assembly once per session, avoiding per-operation compilation.
    [switch]$Serve
)

$ErrorActionPreference = "Stop"
# Progress records would corrupt the one-JSON-response-per-line serve pipe.
$ProgressPreference = "SilentlyContinue"
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type -ReferencedAssemblies @(
    'System.dll',
    'WindowsBase',
    [System.Drawing.Bitmap].Assembly.Location,
    [Windows.Automation.AutomationElement].Assembly.Location,
    [Windows.Automation.AutomationIdentifier].Assembly.Location
) -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;

public static class OrcaDesktopWin32 {
    // Default proxy discovery needs a typed caller before PowerShell's dynamic stack frames.
    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    public static void InitializeAutomation() {
        System.Windows.Automation.ClientSettings.RegisterClientSideProviders(
            new System.Windows.Automation.ClientSideProviderDescription[0]);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public INPUTUNION data;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
        [FieldOffset(0)]
        public MOUSEINPUT mouse;
        [FieldOffset(0)]
        public KEYBDINPUT keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint flags;
        public uint time;
        public UIntPtr extraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort virtualKey;
        public ushort scanCode;
        public uint flags;
        public uint time;
        public UIntPtr extraInfo;
    }

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool ScreenToClient(IntPtr hwnd, ref POINT point);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hwnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hwnd, uint command);

    [DllImport("user32.dll", EntryPoint = "GetClassNameW", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder className, int maxCount);

    [DllImport("user32.dll", EntryPoint = "GetWindowTextW", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int maxCount);

    [DllImport("user32.dll", EntryPoint = "GetWindowTextLengthW")]
    private static extern int GetWindowTextLength(IntPtr hwnd);

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    // A visible top-level window of the process; tooltips, menus and their shadows are transient popups, not targets.
    public static bool IsTargetWindow(IntPtr hwnd, int processId) {
        const uint rootAncestor = 2;
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd) || !IsWindowVisible(hwnd) || GetAncestor(hwnd, rootAncestor) != hwnd) {
            return false;
        }
        uint ownerProcessId;
        GetWindowThreadProcessId(hwnd, out ownerProcessId);
        if (ownerProcessId != (uint)processId) {
            return false;
        }
        var className = new System.Text.StringBuilder(256);
        GetClassName(hwnd, className, className.Capacity);
        var name = className.ToString();
        return name != "tooltips_class32" && name != "#32768" && name != "SysShadow";
    }

    // Process.MainWindowHandle's rule (first visible unowned window in z-order) without transient popups.
    public static IntPtr FindMainTargetWindow(int processId) {
        const uint ownerWindow = 4;
        var found = IntPtr.Zero;
        EnumWindows((hwnd, _) => {
            if (GetWindow(hwnd, ownerWindow) != IntPtr.Zero || !IsTargetWindow(hwnd, processId)) {
                return true;
            }
            found = hwnd;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    // Every visible top-level window of the process, in z-order (EnumWindows order).
    public static IntPtr[] GetProcessTargetWindows(int processId) {
        var found = new List<IntPtr>();
        EnumWindows((hwnd, _) => {
            if (IsTargetWindow(hwnd, processId)) { found.Add(hwnd); }
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    // Reads the caption Windows stores, without sending the target a message, so a hung window cannot block it.
    public static string GetWindowTitle(IntPtr hwnd) {
        var title = new System.Text.StringBuilder(GetWindowTextLength(hwnd) + 1);
        GetWindowText(hwnd, title, title.Capacity);
        return title.ToString();
    }

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT point);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    // DWMWA_CLOAKED: the shell hides windows on other virtual desktops this way; raising one switches desktops.
    public static bool IsWindowCloaked(IntPtr hwnd) {
        int cloaked;
        return DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0;
    }

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    public static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MONITORINFOEX {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szDevice;
    }

    private delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);

    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);

    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfoEx(IntPtr monitor, ref MONITORINFOEX info);

    [DllImport("user32.dll")]
    private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc callback, IntPtr data);

    // Effective DPI of a monitor (96 = 100%). Available since Windows 8.1; the caller falls back
    // to GetWindowDpi when shcore is missing.
    [DllImport("shcore.dll")]
    private static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint dpiX, out uint dpiY);

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hwnd);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int awareness);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    // The sidecar reads UIA frames and window rects side by side, then moves the pointer in the same
    // pixels. Windows PowerShell starts DPI-unaware, where rects and SetCursorPos are scaled on a
    // 125%/150% monitor while UIA stays physical. Set the process context once, before any read.
    public static string InitializeDpiAwareness() {
        try {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) { return "per_monitor_v2"; }
        } catch (EntryPointNotFoundException) {}
        try {
            if (SetProcessDpiAwarenessContext(new IntPtr(-3))) { return "per_monitor"; }
        } catch (EntryPointNotFoundException) {}
        try {
            if (SetProcessDpiAwareness(2) == 0) { return "per_monitor"; }
        } catch (EntryPointNotFoundException) {}
        try {
            if (SetProcessDPIAware()) { return "system"; }
        } catch (EntryPointNotFoundException) {}
        return "unaware";
    }

    // A host manifest can lock the process context; overriding the calling thread still makes its
    // rect and pointer APIs agree with UIA.
    public static bool EnablePerMonitorV2OnThread() {
        try { return SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero; }
        catch (EntryPointNotFoundException) { return false; }
    }

    // Monitor ordinal in EnumDisplayMonitors order; -1 when the window has no monitor.
    public static int GetMonitorIndex(IntPtr hwnd) {
        var target = MonitorFromWindow(hwnd, 2);
        if (target == IntPtr.Zero) { return -1; }
        var index = -1;
        var current = 0;
        MonitorEnumProc callback = delegate(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data) {
            if (monitor == target) { index = current; return false; }
            current++;
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, callback, IntPtr.Zero);
        return index;
    }

    // [left, top, right, bottom] of the monitor the window is on, in virtual-screen pixels.
    public static long[] GetMonitorBounds(IntPtr hwnd) {
        var monitor = MonitorFromWindow(hwnd, 2);
        if (monitor == IntPtr.Zero) { return null; }
        var info = new MONITORINFO();
        info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        if (!GetMonitorInfo(monitor, ref info)) { return null; }
        return new long[] { info.rcMonitor.Left, info.rcMonitor.Top, info.rcMonitor.Right, info.rcMonitor.Bottom };
    }

    // Effective DPI of the window's monitor (96 = 100%); 0 when the API is unavailable.
    public static int GetWindowDpi(IntPtr hwnd) {
        try { return (int)GetDpiForWindow(hwnd); }
        catch (EntryPointNotFoundException) { return 0; }
    }

    private static int MonitorDpi(IntPtr monitor) {
        try {
            uint dpiX;
            uint dpiY;
            if (GetDpiForMonitor(monitor, 0, out dpiX, out dpiY) == 0) { return (int)dpiX; }
        } catch (EntryPointNotFoundException) {
        } catch (DllNotFoundException) {
        }
        return 0;
    }

    // Every monitor in EnumDisplayMonitors order, the same order GetMonitorIndex reports.
    public static IntPtr[] GetMonitorHandles() {
        var handles = new List<IntPtr>();
        MonitorEnumProc callback = delegate(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data) {
            handles.Add(monitor);
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, callback, IntPtr.Zero);
        return handles.ToArray();
    }

    // [left, top, right, bottom, workLeft, workTop, workRight, workBottom, primary, dpi].
    public static long[] GetMonitorMetrics(IntPtr monitor) {
        var info = new MONITORINFOEX();
        info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
        if (!GetMonitorInfoEx(monitor, ref info)) { return null; }
        return new long[] {
            info.rcMonitor.Left, info.rcMonitor.Top, info.rcMonitor.Right, info.rcMonitor.Bottom,
            info.rcWork.Left, info.rcWork.Top, info.rcWork.Right, info.rcWork.Bottom,
            (info.dwFlags & 1) != 0 ? 1 : 0,
            MonitorDpi(monitor)
        };
    }

    public static long[] GetMonitorMetricsForWindow(IntPtr hwnd) {
        var monitor = MonitorFromWindow(hwnd, 2);
        return monitor == IntPtr.Zero ? null : GetMonitorMetrics(monitor);
    }

    // "\\.\DISPLAY1" for a monitor handle; null when unavailable.
    public static string GetMonitorDeviceForHandle(IntPtr monitor) {
        if (monitor == IntPtr.Zero) { return null; }
        var info = new MONITORINFOEX();
        info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
        if (!GetMonitorInfoEx(monitor, ref info)) { return null; }
        return info.szDevice;
    }

    // "\\.\DISPLAY1" from the monitor a window is on; null when unavailable.
    public static string GetMonitorDeviceForWindow(IntPtr hwnd) {
        return GetMonitorDeviceForHandle(MonitorFromWindow(hwnd, 2));
    }

    [DllImport("user32.dll")]
    private static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT point, uint flags);

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO {
        public int cbSize;
        public uint flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMoveSize;
        public IntPtr hwndCaret;
        public RECT rcCaret;
    }

    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint threadId, ref GUITHREADINFO info);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint code, uint mapType);

    [DllImport("user32.dll", EntryPoint = "VkKeyScanW", CharSet = CharSet.Unicode)]
    private static extern short VkKeyScan(char ch);

    // The control that holds keyboard focus in the target window's thread, even when the window is
    // not foreground; keyboard messages go there rather than to the top-level window.
    public static IntPtr GetKeyboardTarget(IntPtr root, int processId) {
        uint owner;
        var threadId = GetWindowThreadProcessId(root, out owner);
        if (threadId == 0) { return root; }
        var info = new GUITHREADINFO();
        info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (!GetGUIThreadInfo(threadId, ref info) || info.hwndFocus == IntPtr.Zero) { return root; }
        uint focusOwner;
        GetWindowThreadProcessId(info.hwndFocus, out focusOwner);
        if (focusOwner != (uint)processId) { return root; }
        if (GetAncestor(info.hwndFocus, 2) != root) { return root; }
        return info.hwndFocus;
    }

    public static int GetScanCode(int virtualKey) {
        try { return (int)(MapVirtualKey((uint)virtualKey, 0) & 0xff); }
        catch (EntryPointNotFoundException) { return 0; }
    }

    // -1 when the character has no virtual key on the current layout.
    public static int GetVirtualKeyForChar(char ch) {
        try { return (int)VkKeyScan(ch); }
        catch (EntryPointNotFoundException) { return -1; }
    }

    // Sync key delivery avoids the target message loop translating our injected WM_KEYDOWN
    // into a second WM_CHAR (which would insert every character twice).
    public static bool SendKeyMessage(IntPtr hwnd, uint message, int virtualKey, int scanCode, bool alt) {
        var keyUp = message == 0x0101 || message == 0x0105;
        var extended = virtualKey == 0x25 || virtualKey == 0x26 || virtualKey == 0x27 || virtualKey == 0x28 ||
            virtualKey == 0x2E || virtualKey == 0x24 || virtualKey == 0x23 || virtualKey == 0x21 ||
            virtualKey == 0x22 || virtualKey == 0x2D || virtualKey == 0x2C;
        long lParam = 1L | ((long)(scanCode & 0xff) << 16);
        if (extended) { lParam |= 0x01000000L; }
        if (alt) { lParam |= 0x20000000L; }
        if (keyUp) { lParam |= 0xC0000000L; }
        IntPtr result;
        return SendMessageTimeout(hwnd, message, (IntPtr)virtualKey, (IntPtr)lParam, 0x0002, 2000, out result) != IntPtr.Zero;
    }

    public static bool SendCharMessage(IntPtr hwnd, int character) {
        IntPtr result;
        return SendMessageTimeout(hwnd, 0x0102, (IntPtr)character, new IntPtr(1), 0x0002, 2000, out result) != IntPtr.Zero;
    }

    // The deepest child of root that contains the screen point, without consulting z-order: a
    // covered window must still receive background input at the point the agent targeted.
    public static IntPtr FindDeepestChildAt(IntPtr root, int processId, int screenX, int screenY) {
        var current = root;
        for (var depth = 0; depth < 32; depth++) {
            var point = new POINT { X = screenX, Y = screenY };
            if (!ScreenToClient(current, ref point)) { break; }
            var child = ChildWindowFromPointEx(current, point, 0x0007);
            if (child == IntPtr.Zero || child == current) { break; }
            uint owner;
            GetWindowThreadProcessId(child, out owner);
            if (owner != (uint)processId) { break; }
            current = child;
        }
        return current;
    }

    // Client coordinates for a screen point, or null when the window is gone.
    public static long[] ScreenToClientPoint(IntPtr hwnd, int screenX, int screenY) {
        var point = new POINT { X = screenX, Y = screenY };
        if (!ScreenToClient(hwnd, ref point)) { return null; }
        return new long[] { point.X, point.Y };
    }

    // Posts a mouse message with client coordinates; false when the target's queue rejects it.
    public static bool PostMouse(IntPtr hwnd, uint message, int clientX, int clientY, int keyState) {
        var low = (uint)(clientX & 0xffff);
        var high = (uint)(clientY & 0xffff);
        var packed = (long)((high << 16) | low);
        return PostMessage(hwnd, message, (IntPtr)keyState, (IntPtr)packed);
    }

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeoutString(IntPtr hwnd, uint message, IntPtr wParam, string lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeoutBuffer(IntPtr hwnd, uint message, IntPtr wParam, System.Text.StringBuilder lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hwnd);

    [DllImport("user32.dll", EntryPoint = "PostMessageW")]
    public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern IntPtr GetParent(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern int GetDlgCtrlID(IntPtr hwnd);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    public static extern int GetWindowLong(IntPtr hwnd, int index);

    [DllImport("user32.dll")]
    private static extern bool IsHungAppWindow(IntPtr hwnd);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int informationClass, IntPtr information, int length, out int returnLength);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

    // WM_NULL round trip; SMTO_ABORTIFHUNG returns at once for a window Windows already marks hung.
    public static bool IsWindowHung(IntPtr hwnd, uint timeoutMilliseconds) {
        IntPtr result;
        if (SendMessageTimeout(hwnd, 0, IntPtr.Zero, IntPtr.Zero, 0x0002, timeoutMilliseconds, out result) != IntPtr.Zero) {
            return false;
        }
        const int errorTimeout = 1460;
        // Other failures (a closed window, UIPI refusing an elevated target) are not hangs.
        return Marshal.GetLastWin32Error() == errorTimeout || IsHungAppWindow(hwnd);
    }

    const uint AbortIfHung = 0x0002;
    const uint EditMessageTimeoutMilliseconds = 2000;

    // EM_REPLACESEL: user32 marshals its string across processes and the edit needs no focus; false when it did not answer.
    public static bool ReplaceEditSelection(IntPtr hwnd, string text) {
        IntPtr result;
        return SendMessageTimeoutString(hwnd, 0x00C2, new IntPtr(1), text, AbortIfHung, EditMessageTimeoutMilliseconds, out result) != IntPtr.Zero;
    }

    // WM_GETTEXT, at most maxLength characters; null when the window did not answer.
    public static string GetEditText(IntPtr hwnd, int maxLength) {
        IntPtr length;
        if (SendMessageTimeout(hwnd, 0x000E, IntPtr.Zero, IntPtr.Zero, AbortIfHung, EditMessageTimeoutMilliseconds, out length) == IntPtr.Zero) { return null; }
        if (length.ToInt64() <= 0) { return ""; }
        var capacity = (int)Math.Min(Math.Max(0L, length.ToInt64()), (long)maxLength) + 1;
        var buffer = new System.Text.StringBuilder(capacity);
        IntPtr copied;
        if (SendMessageTimeoutBuffer(hwnd, 0x000D, new IntPtr(capacity), buffer, AbortIfHung, EditMessageTimeoutMilliseconds, out copied) == IntPtr.Zero) { return null; }
        return buffer.ToString();
    }

    // A control message with no pointer arguments; null when the window did not answer.
    public static long? SendControlMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam) {
        IntPtr result;
        if (SendMessageTimeout(hwnd, message, wParam, lParam, AbortIfHung, EditMessageTimeoutMilliseconds, out result) == IntPtr.Zero) { return null; }
        return result.ToInt64();
    }

    // An exact-name search such as CB_FINDSTRINGEXACT, whose string user32 marshals across processes; null when unanswered.
    public static long? FindControlString(IntPtr hwnd, uint message, int start, string name) {
        IntPtr result;
        if (SendMessageTimeoutString(hwnd, message, new IntPtr(start), name, AbortIfHung, EditMessageTimeoutMilliseconds, out result) == IntPtr.Zero) { return null; }
        return result.ToInt64();
    }

    // An item's text through a length/text message pair such as CB_GETLBTEXTLEN/CB_GETLBTEXT; null when unanswered.
    public static string GetControlItemText(IntPtr hwnd, uint lengthMessage, uint textMessage, int index) {
        IntPtr length;
        if (SendMessageTimeout(hwnd, lengthMessage, new IntPtr(index), IntPtr.Zero, AbortIfHung, EditMessageTimeoutMilliseconds, out length) == IntPtr.Zero || length.ToInt64() < 0) { return null; }
        var buffer = new System.Text.StringBuilder((int)length.ToInt64() + 1);
        IntPtr copied;
        if (SendMessageTimeoutBuffer(hwnd, textMessage, new IntPtr(index), buffer, AbortIfHung, EditMessageTimeoutMilliseconds, out copied) == IntPtr.Zero) { return null; }
        return buffer.ToString();
    }

    public static int GetClientHeight(IntPtr hwnd) {
        RECT rect;
        return GetClientRect(hwnd, out rect) ? rect.Bottom - rect.Top : 0;
    }

    // EM_GETSEL as [start, end]; null when the edit did not answer or an offset is past the 16-bit return value.
    public static int[] GetEditSelection(IntPtr hwnd) {
        IntPtr result;
        if (SendMessageTimeout(hwnd, 0x00B0, IntPtr.Zero, IntPtr.Zero, AbortIfHung, EditMessageTimeoutMilliseconds, out result) == IntPtr.Zero) { return null; }
        var packed = result.ToInt64() & 0xFFFFFFFFL;
        if (packed == 0xFFFFFFFFL) { return null; }
        return new[] { (int)(packed & 0xFFFF), (int)(packed >> 16) };
    }

    // One SendInput batch of KEYEVENTF_UNICODE characters, so any layout types them and no other input interleaves.
    public static bool SendUnicodeText(string text) {
        const uint keyboardInput = 1;
        const uint keyUp = 0x0002;
        const uint unicode = 0x0004;
        const byte returnKey = 0x0D;
        const byte tabKey = 0x09;
        var inputs = new List<INPUT>();
        foreach (var unit in text) {
            if (unit == '\r') { continue; }
            // Why: Return and Tab go as keys, as SendKeys sent them, so dialogs and forms act on them.
            if (unit == '\n' || unit == '\t') {
                var key = unit == '\n' ? returnKey : tabKey;
                inputs.Add(KeyboardInput(keyboardInput, key, 0));
                inputs.Add(KeyboardInput(keyboardInput, key, keyUp));
                continue;
            }
            inputs.Add(UnicodeInput(unit, unicode));
            inputs.Add(UnicodeInput(unit, unicode | keyUp));
        }
        var values = inputs.ToArray();
        if (values.Length == 0) { return true; }
        return SendInput((uint)values.Length, values, Marshal.SizeOf(typeof(INPUT))) == (uint)values.Length;
    }

    // Mandatory integrity RID (0x2000 medium, 0x3000 high), or -1 when the process cannot be queried.
    public static int GetProcessIntegrityLevel(int processId) {
        const uint processQueryLimitedInformation = 0x1000;
        const uint tokenQuery = 0x0008;
        const int tokenIntegrityLevel = 25;
        var process = OpenProcess(processQueryLimitedInformation, false, processId);
        if (process == IntPtr.Zero) { return -1; }
        var token = IntPtr.Zero;
        var buffer = IntPtr.Zero;
        try {
            if (!OpenProcessToken(process, tokenQuery, out token)) { return -1; }
            int length;
            GetTokenInformation(token, tokenIntegrityLevel, IntPtr.Zero, 0, out length);
            if (length <= 0) { return -1; }
            buffer = Marshal.AllocHGlobal(length);
            if (!GetTokenInformation(token, tokenIntegrityLevel, buffer, length, out length)) { return -1; }
            var sid = Marshal.ReadIntPtr(buffer);
            int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            if (count <= 0) { return -1; }
            return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
        } finally {
            if (buffer != IntPtr.Zero) { Marshal.FreeHGlobal(buffer); }
            if (token != IntPtr.Zero) { CloseHandle(token); }
            CloseHandle(process);
        }
    }

    private sealed class WindowCapture {
        private readonly object gate = new object();
        private readonly IntPtr hwnd;
        private readonly int width;
        private readonly int height;
        private bool abandoned;
        private System.Drawing.Bitmap result;

        public WindowCapture(IntPtr hwnd, int width, int height) {
            this.hwnd = hwnd;
            this.width = width;
            this.height = height;
        }

        public void Run() {
            System.Drawing.Bitmap bitmap = null;
            try { bitmap = RenderWindow(hwnd, width, height); } catch {}
            lock (gate) {
                if (abandoned) {
                    if (bitmap != null) { bitmap.Dispose(); }
                } else {
                    result = bitmap;
                }
            }
        }

        public System.Drawing.Bitmap Take() {
            lock (gate) {
                abandoned = true;
                return result;
            }
        }
    }

    // Renders the window itself, so covering windows are not captured; null when the render is unusable or too slow.
    public static System.Drawing.Bitmap CaptureWindow(IntPtr hwnd, int width, int height, int timeoutMilliseconds) {
        var capture = new WindowCapture(hwnd, width, height);
        var thread = new System.Threading.Thread(capture.Run);
        thread.IsBackground = true;
        thread.Start();
        // Why: PrintWindow waits on the target's WM_PRINT with no timeout; a stuck render must not stall the serve loop.
        thread.Join(timeoutMilliseconds);
        return capture.Take();
    }

    private static System.Drawing.Bitmap RenderWindow(IntPtr hwnd, int width, int height) {
        var previousDpiContext = IntPtr.Zero;
        try {
            // Per-monitor-aware V2: a DPI-unaware caller would get a scaled rect but a full-size render.
            previousDpiContext = SetThreadDpiAwarenessContext(new IntPtr(-4));
        } catch (EntryPointNotFoundException) {}
        System.Drawing.Bitmap rendered = null;
        try {
            RECT rect;
            if (!GetWindowRect(hwnd, out rect)) { return null; }
            var renderedWidth = rect.Right - rect.Left;
            var renderedHeight = rect.Bottom - rect.Top;
            if (renderedWidth <= 0 || renderedHeight <= 0) { return null; }
            rendered = new System.Drawing.Bitmap(renderedWidth, renderedHeight, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            var printed = false;
            using (var graphics = System.Drawing.Graphics.FromImage(rendered)) {
                var hdc = graphics.GetHdc();
                try {
                    // PW_RENDERFULLCONTENT includes DirectComposition content (Chromium, Electron, WinUI).
                    printed = PrintWindow(hwnd, hdc, 2);
                } finally {
                    graphics.ReleaseHdc(hdc);
                }
            }
            if (!printed) { return null; }
            var whole = new System.Drawing.Rectangle(0, 0, renderedWidth, renderedHeight);
            if (UniformColor(rendered, whole) >= 0) { return null; }
            // A black client area inside a drawn frame means the content itself did not render.
            var client = GetClientRegion(hwnd, rect, renderedWidth, renderedHeight);
            if (client.Width > 0 && client.Height > 0 && UniformColor(rendered, client) == 0) { return null; }
            if (renderedWidth == width && renderedHeight == height) {
                var result = rendered;
                rendered = null;
                return result;
            }
            // Keep screenshot pixels in the same window coordinate space as element frames and clicks.
            var scaled = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            using (var graphics = System.Drawing.Graphics.FromImage(scaled)) {
                graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
                graphics.DrawImage(rendered, 0, 0, width, height);
            }
            return scaled;
        } finally {
            if (rendered != null) { rendered.Dispose(); }
            if (previousDpiContext != IntPtr.Zero) { SetThreadDpiAwarenessContext(previousDpiContext); }
        }
    }

    // Uniform 24-bit color of the region, or -1 when it holds more than one color.
    private static int UniformColor(System.Drawing.Bitmap bitmap, System.Drawing.Rectangle region) {
        var data = bitmap.LockBits(region, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
        try {
            var row = new int[region.Width];
            var first = Marshal.ReadInt32(data.Scan0) & 0xFFFFFF;
            for (var y = 0; y < region.Height; y++) {
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                foreach (var pixel in row) {
                    if ((pixel & 0xFFFFFF) != first) { return -1; }
                }
            }
            return first;
        } finally {
            bitmap.UnlockBits(data);
        }
    }

    // Client area in window-bitmap coordinates, clipped to the bitmap; empty when unknown.
    private static System.Drawing.Rectangle GetClientRegion(IntPtr hwnd, RECT window, int width, int height) {
        RECT client;
        var origin = new POINT();
        if (!GetClientRect(hwnd, out client) || !ClientToScreen(hwnd, ref origin)) { return System.Drawing.Rectangle.Empty; }
        var region = new System.Drawing.Rectangle(origin.X - window.Left, origin.Y - window.Top, client.Right - client.Left, client.Bottom - client.Top);
        region.Intersect(new System.Drawing.Rectangle(0, 0, width, height));
        return region;
    }

    public static void SendModifiedClick(byte[] modifiers, uint mouseDown, uint mouseUp, int holdMs) {
        const uint keyboardInput = 1;
        const uint mouseInput = 0;
        const uint keyUp = 0x0002;
        var press = new List<INPUT>();
        foreach (var modifier in modifiers) {
            press.Add(KeyboardInput(keyboardInput, modifier, 0));
        }
        press.Add(MouseInput(mouseInput, mouseDown));
        var pressValues = press.ToArray();
        var sent = SendInput((uint)pressValues.Length, pressValues, Marshal.SizeOf(typeof(INPUT)));
        if (sent != (uint)pressValues.Length) {
            var releases = new List<INPUT>();
            releases.Add(MouseInput(mouseInput, mouseUp));
            for (var index = modifiers.Length - 1; index >= 0; index--) {
                releases.Add(KeyboardInput(keyboardInput, modifiers[index], keyUp));
            }
            var releaseValues = releases.ToArray();
            SendInput((uint)releaseValues.Length, releaseValues, Marshal.SizeOf(typeof(INPUT)));
            throw new InvalidOperationException("SendInput did not complete the modified click");
        }
        if (holdMs > 0) { System.Threading.Thread.Sleep(holdMs); }
        var up = new List<INPUT>();
        up.Add(MouseInput(mouseInput, mouseUp));
        for (var index = modifiers.Length - 1; index >= 0; index--) {
            up.Add(KeyboardInput(keyboardInput, modifiers[index], keyUp));
        }
        var upValues = up.ToArray();
        if (SendInput((uint)upValues.Length, upValues, Marshal.SizeOf(typeof(INPUT))) != (uint)upValues.Length) {
            throw new InvalidOperationException("SendInput did not complete the modified click release");
        }
    }

    // Foreground key events through SendInput (scancode + extended-key flag), not SendKeys.
    public static bool SendVirtualKey(int virtualKey, bool down) {
        const uint keyboardInput = 1;
        const uint keyUp = 0x0002;
        const uint extended = 0x0001;
        byte vk = (byte)(virtualKey & 0xff);
        uint scan = MapVirtualKey(vk, 0) & 0xff;
        uint flags = down ? 0u : keyUp;
        if (IsOrcaExtendedKey(vk)) { flags |= extended; }
        INPUT input = new INPUT {
            type = keyboardInput,
            data = new INPUTUNION {
                keyboard = new KEYBDINPUT { virtualKey = vk, scanCode = (ushort)scan, flags = flags }
            }
        };
        INPUT[] values = new INPUT[] { input };
        return SendInput(1, values, Marshal.SizeOf(typeof(INPUT))) == 1;
    }

    private static bool IsOrcaExtendedKey(byte vk) {
        if (vk >= 0x21 && vk <= 0x28) { return true; }
        return vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x90 || vk == 0xA3 || vk == 0xA5 || vk == 0x2C || vk == 0x91 || vk == 0x2F;
    }

    private static INPUT KeyboardInput(uint type, byte virtualKey, uint flags) {
        return new INPUT {
            type = type,
            data = new INPUTUNION {
                keyboard = new KEYBDINPUT { virtualKey = virtualKey, flags = flags }
            }
        };
    }

    private static INPUT UnicodeInput(char unit, uint flags) {
        return new INPUT {
            type = 1,
            data = new INPUTUNION {
                keyboard = new KEYBDINPUT { scanCode = unit, flags = flags }
            }
        };
    }

    private static INPUT MouseInput(uint type, uint flags) {
        return new INPUT {
            type = type,
            data = new INPUTUNION {
                mouse = new MOUSEINPUT { flags = flags }
            }
        };
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFOEX {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateProcessW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string applicationName, System.Text.StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFOEX startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr attributeList, int attributeCount, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr attributeList, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previousValue, IntPtr returnSize);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr attributeList);

    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    // Starts an app without handing it the caller's right to take the foreground (design from agent-desktop #615):
    // the desktop shell is its parent when Windows allows it, and its first ShowWindow is SW_SHOWNOACTIVATE.
    public static int LaunchWithoutForeground(string executable, string workingDirectory) {
        const uint processCreateProcess = 0x0080;
        const uint extendedStartupInfoPresent = 0x00080000;
        const int procThreadAttributeParentProcess = 0x00020000;
        const int startfUseShowWindow = 0x0001;
        const short swShowNoActivate = 4;
        const int errorAccessDenied = 5;
        uint shellProcessId;
        GetWindowThreadProcessId(GetShellWindow(), out shellProcessId);
        if (shellProcessId == 0) {
            throw new InvalidOperationException("no desktop shell is running to start the app under");
        }
        var shell = OpenProcess(processCreateProcess, false, (int)shellProcessId);
        if (shell == IntPtr.Zero) {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "could not open the desktop shell process");
        }
        var attributes = IntPtr.Zero;
        var parentHandle = IntPtr.Zero;
        var attributesInitialized = false;
        try {
            var size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            attributes = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref size)) {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
            attributesInitialized = true;
            // CreateProcess reads the handle through this pointer, so it must outlive the call.
            parentHandle = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(parentHandle, shell);
            if (!UpdateProcThreadAttribute(attributes, 0, (IntPtr)procThreadAttributeParentProcess, parentHandle, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
            var startup = new STARTUPINFOEX();
            startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            startup.StartupInfo.dwFlags = startfUseShowWindow;
            startup.StartupInfo.wShowWindow = swShowNoActivate;
            startup.lpAttributeList = attributes;
            PROCESS_INFORMATION process;
            var commandLine = new System.Text.StringBuilder("\"" + executable + "\"");
            if (!CreateProcess(executable, commandLine, IntPtr.Zero, IntPtr.Zero, false, extendedStartupInfoPresent, IntPtr.Zero, workingDirectory, ref startup, out process)) {
                var error = Marshal.GetLastWin32Error();
                // Why: Windows can refuse the shell as the parent with ACCESS_DENIED on recent builds;
                // the first ShowWindow is still SW_SHOWNOACTIVATE, so start as our own child instead.
                if (error != errorAccessDenied) { throw new System.ComponentModel.Win32Exception(error); }
                DeleteProcThreadAttributeList(attributes);
                attributesInitialized = false;
                if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref size)) {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                }
                attributesInitialized = true;
                startup.lpAttributeList = attributes;
                commandLine = new System.Text.StringBuilder("\"" + executable + "\"");
                if (!CreateProcess(executable, commandLine, IntPtr.Zero, IntPtr.Zero, false, extendedStartupInfoPresent, IntPtr.Zero, workingDirectory, ref startup, out process)) {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                }
            }
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
            return process.dwProcessId;
        } finally {
            if (attributesInitialized) { DeleteProcThreadAttributeList(attributes); }
            if (attributes != IntPtr.Zero) { Marshal.FreeHGlobal(attributes); }
            if (parentHandle != IntPtr.Zero) { Marshal.FreeHGlobal(parentHandle); }
            CloseHandle(shell);
        }
    }

    // Bottom of the z-order without activating: the window stays restored and drivable but covers nothing.
    public static bool SendWindowToBack(IntPtr hwnd) {
        const uint swpNoSize = 0x0001;
        const uint swpNoMove = 0x0002;
        const uint swpNoActivate = 0x0010;
        return SetWindowPos(hwnd, new IntPtr(1), 0, 0, 0, 0, swpNoSize | swpNoMove | swpNoActivate);
    }

    // 按 z 序返回指定类名的可见顶层窗口。UWP/AppX 应用启动后本身没有可见顶层窗口，
    // 窗口实际由 ApplicationFrameHost 承载，类名为 ApplicationFrameWindow。
    public static IntPtr[] GetTopLevelWindows(string className) {
        var found = new List<IntPtr>();
        EnumWindows((hwnd, _) => {
            const uint rootAncestor = 2;
            if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || GetAncestor(hwnd, rootAncestor) != hwnd) {
                return true;
            }
            if (className != null) {
                var buffer = new System.Text.StringBuilder(256);
                GetClassName(hwnd, buffer, buffer.Capacity);
                if (buffer.ToString() != className) { return true; }
            }
            found.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    // 判断窗口是否为 ApplicationFrameHost 承载 UWP 应用的外框窗口。
    public static bool IsApplicationFrameWindow(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) { return false; }
        var buffer = new System.Text.StringBuilder(256);
        GetClassName(hwnd, buffer, buffer.Capacity);
        return buffer.ToString() == "ApplicationFrameWindow";
    }

    // ---------- UIA tree capture ----------
    // PowerShell walked the tree with one COM call per property (and again per element lookup).
    // The capture below reads each node through one CacheRequest and does traversal/lookup in
    // compiled code; the PowerShell layer keeps only post-processing that touches plain strings.

    public class OrcaFrame {
        public double x { get; set; }
        public double y { get; set; }
        public double width { get; set; }
        public double height { get; set; }
    }

    public class OrcaElementRecord {
        public int index { get; set; }
        public int[] runtimeId { get; set; }
        public string automationId { get; set; }
        public string name { get; set; }
        public string controlType { get; set; }
        public string localizedControlType { get; set; }
        public string className { get; set; }
        public string value { get; set; }
        public bool isSelected { get; set; }
        public bool isDisabled { get; set; }
        public long nativeWindowHandle { get; set; }
        public OrcaFrame frame { get; set; }
        public string[] actions { get; set; }
    }

    public class OrcaTruncation {
        public bool truncated { get; set; }
        public int maxNodes { get; set; }
        public int maxDepth { get; set; }
        public bool maxDepthReached { get; set; }
    }

    public class OrcaTreeResult {
        public OrcaElementRecord[] elements { get; set; }
        public string[] lines { get; set; }
        public OrcaTruncation truncation { get; set; }
    }

    private class OrcaUiaNode {
        public AutomationElement Element { get; set; }
        public int[] RuntimeId { get; set; }
        public bool RuntimeIdOk { get; set; }
        public string Name { get; set; }
        public string ControlType { get; set; }
        public string LocalizedControlType { get; set; }
        public string AutomationId { get; set; }
        public string ClassName { get; set; }
        public string Value { get; set; }
        public bool IsEnabled { get; set; }
        public bool IsSelected { get; set; }
        public long NativeWindowHandle { get; set; }
        public bool HasBounds { get; set; }
        public double BoundsX { get; set; }
        public double BoundsY { get; set; }
        public double BoundsWidth { get; set; }
        public double BoundsHeight { get; set; }
        public string[] Actions { get; set; }
    }

    private static readonly string[] OrcaSensitiveTerms = new string[] {
        "password", "passcode", "passphrase", "secret", "one-time code", "one-time password", "verification code", "recovery code"
    };

    private static bool OrcaIsSensitiveNode(string localizedControlType, string controlType, string name, string automationId, string className, bool isPassword) {
        if (isPassword) { return true; }
        string haystack = Regex.Replace(((localizedControlType ?? "") + " " + (controlType ?? "") + " " + (name ?? "") + " " + (automationId ?? "") + " " + (className ?? "")), @"\s+", " ").ToLowerInvariant();
        foreach (string term in OrcaSensitiveTerms) {
            if (haystack.Contains(term)) { return true; }
        }
        return Regex.IsMatch(haystack, @"(^|[^a-z0-9])pin([^a-z0-9]|$)");
    }

    private static bool OrcaIsEditClass(string className) {
        return !string.IsNullOrEmpty(className) && Regex.IsMatch(className, @"^(?:WindowsForms\d+\.)?(?:Edit|RichEdit\w*)(?:\.|$)", RegexOptions.IgnoreCase);
    }

    private static string OrcaTrimValue(string value, int limit) {
        if (value == null) { return ""; }
        if (value.Length > limit) { return value.Substring(0, limit) + "..."; }
        return value;
    }

    private static OrcaUiaNode ReadOrcaNode(AutomationElement element, int textLimit, int[] runtimeId, bool runtimeIdOk) {
        CacheRequest request = new CacheRequest();
        request.AutomationElementMode = AutomationElementMode.Full;
        request.Add(AutomationElement.NameProperty);
        request.Add(AutomationElement.ControlTypeProperty);
        request.Add(AutomationElement.LocalizedControlTypeProperty);
        request.Add(AutomationElement.AutomationIdProperty);
        request.Add(AutomationElement.ClassNameProperty);
        request.Add(AutomationElement.IsEnabledProperty);
        request.Add(AutomationElement.IsPasswordProperty);
        request.Add(AutomationElement.NativeWindowHandleProperty);
        request.Add(AutomationElement.BoundingRectangleProperty);
        request.Add(ValuePattern.Pattern);
        request.Add(RangeValuePattern.Pattern);
        request.Add(SelectionItemPattern.Pattern);
        request.Add(ExpandCollapsePattern.Pattern);
        request.Add(InvokePattern.Pattern);
        request.Add(TogglePattern.Pattern);
        request.Add(ScrollPattern.Pattern);
        request.Add(ScrollItemPattern.Pattern);
        AutomationElement cached = element;
        try { cached = element.GetUpdatedCache(request); } catch { cached = element; }

        OrcaUiaNode node = new OrcaUiaNode();
        node.Element = cached;
        node.RuntimeId = runtimeId ?? new int[0];
        node.RuntimeIdOk = runtimeIdOk;
        try { node.Name = cached.Current.Name ?? ""; } catch { node.Name = ""; }
        try {
            ControlType controlType = cached.Current.ControlType;
            node.ControlType = controlType == null ? "" : (controlType.ProgrammaticName ?? "");
        } catch { node.ControlType = ""; }
        try { node.LocalizedControlType = cached.Current.LocalizedControlType ?? ""; } catch { node.LocalizedControlType = ""; }
        try { node.AutomationId = cached.Current.AutomationId ?? ""; } catch { node.AutomationId = ""; }
        try { node.ClassName = cached.Current.ClassName ?? ""; } catch { node.ClassName = ""; }
        try { node.IsEnabled = cached.Current.IsEnabled; } catch { node.IsEnabled = false; }
        bool isPassword = false;
        try { isPassword = cached.Current.IsPassword; } catch { isPassword = false; }
        try { node.NativeWindowHandle = (long)cached.Current.NativeWindowHandle; } catch { node.NativeWindowHandle = 0; }
        try {
            Rect bounds = cached.Current.BoundingRectangle;
            if (!bounds.IsEmpty) {
                node.HasBounds = true;
                node.BoundsX = bounds.X;
                node.BoundsY = bounds.Y;
                node.BoundsWidth = bounds.Width;
                node.BoundsHeight = bounds.Height;
            }
        } catch { node.HasBounds = false; }

        ValuePattern valuePattern = null;
        try { valuePattern = cached.GetCachedPattern(ValuePattern.Pattern) as ValuePattern; } catch { }
        RangeValuePattern rangePattern = null;
        try { rangePattern = cached.GetCachedPattern(RangeValuePattern.Pattern) as RangeValuePattern; } catch { }
        SelectionItemPattern selectionItem = null;
        try { selectionItem = cached.GetCachedPattern(SelectionItemPattern.Pattern) as SelectionItemPattern; } catch { }
        ExpandCollapsePattern expandPattern = null;
        try { expandPattern = cached.GetCachedPattern(ExpandCollapsePattern.Pattern) as ExpandCollapsePattern; } catch { }
        InvokePattern invokePattern = null;
        try { invokePattern = cached.GetCachedPattern(InvokePattern.Pattern) as InvokePattern; } catch { }
        TogglePattern togglePattern = null;
        try { togglePattern = cached.GetCachedPattern(TogglePattern.Pattern) as TogglePattern; } catch { }
        ScrollPattern scrollPattern = null;
        try { scrollPattern = cached.GetCachedPattern(ScrollPattern.Pattern) as ScrollPattern; } catch { }
        ScrollItemPattern scrollItemPattern = null;
        try { scrollItemPattern = cached.GetCachedPattern(ScrollItemPattern.Pattern) as ScrollItemPattern; } catch { }

        node.IsSelected = false;
        if (selectionItem != null) { try { node.IsSelected = selectionItem.Current.IsSelected; } catch { node.IsSelected = false; } }

        bool sensitive = OrcaIsSensitiveNode(node.LocalizedControlType, node.ControlType, node.Name, node.AutomationId, node.ClassName, isPassword);
        string value = "";
        if (sensitive) {
            value = "[redacted]";
        } else if (valuePattern != null) {
            try { value = valuePattern.Current.Value ?? ""; } catch { value = ""; }
        }
        if (value.Length == 0 && rangePattern != null) {
            try { value = ((double)rangePattern.Current.Value).ToString(CultureInfo.InvariantCulture); } catch { }
        }
        if (value.Length == 0 && node.NativeWindowHandle != 0 && OrcaIsEditClass(node.ClassName)) {
            try {
                string edit = GetEditText(new IntPtr(node.NativeWindowHandle), textLimit + 1);
                if (edit != null) { value = edit; }
            } catch { }
        }
        node.Value = OrcaTrimValue(value, textLimit);

        List<string> actions = new List<string>();
        HashSet<string> seenActions = new HashSet<string>();
        if (invokePattern != null) { if (seenActions.Add("Invoke")) { actions.Add("Invoke"); } }
        if (togglePattern != null) { if (seenActions.Add("Toggle")) { actions.Add("Toggle"); } }
        if (selectionItem != null) { if (seenActions.Add("Select")) { actions.Add("Select"); } }
        if (scrollPattern != null) { if (seenActions.Add("Scroll")) { actions.Add("Scroll"); } }
        if (valuePattern != null) { if (seenActions.Add("SetValue")) { actions.Add("SetValue"); } }
        if (rangePattern != null) {
            bool writable = false;
            try { writable = !rangePattern.Current.IsReadOnly; } catch { writable = false; }
            if (writable && seenActions.Add("SetValue")) { actions.Add("SetValue"); }
        }
        if (expandPattern != null) {
            ExpandCollapseState state = ExpandCollapseState.LeafNode;
            try { state = expandPattern.Current.ExpandCollapseState; } catch { }
            if (state == ExpandCollapseState.Collapsed) { if (seenActions.Add("Expand")) { actions.Add("Expand"); } }
            else if (state == ExpandCollapseState.Expanded) { if (seenActions.Add("Collapse")) { actions.Add("Collapse"); } }
            else if (state == ExpandCollapseState.PartiallyExpanded) {
                if (seenActions.Add("Expand")) { actions.Add("Expand"); }
                if (seenActions.Add("Collapse")) { actions.Add("Collapse"); }
            }
        }
        if (scrollItemPattern != null) { if (seenActions.Add("ScrollToVisible")) { actions.Add("ScrollToVisible"); } }
        node.Actions = actions.ToArray();
        return node;
    }

    private static string JoinOrcaRuntimeId(int[] runtimeId) {
        if (runtimeId == null) { return ""; }
        string[] parts = new string[runtimeId.Length];
        for (int i = 0; i < runtimeId.Length; i++) { parts[i] = runtimeId[i].ToString(CultureInfo.InvariantCulture); }
        return string.Join(".", parts);
    }

    private static string FormatOrcaSnapshotText(string text) {
        if (string.IsNullOrWhiteSpace(text)) { return ""; }
        return Regex.Replace(text, @"\s+", " ").Trim();
    }

    private static string FormatOrcaValueSegment(string roleKey, string title, string value) {
        string clean = FormatOrcaSnapshotText(value);
        if (string.IsNullOrWhiteSpace(clean) || clean == title) { return ""; }
        if (roleKey == "heading" && Regex.IsMatch(clean, @"^\d+$")) { return ""; }
        if (roleKey == "text" || roleKey == "edit" || roleKey == "document" || roleKey == "scroll bar" || roleKey == "progress bar") {
            return " " + clean;
        }
        return ", Value: " + clean;
    }

    private static bool TestOrcaSuppressChildren(string roleKey, string title, string value, string summary) {
        bool hasCompactLabel = !string.IsNullOrWhiteSpace(title) || !string.IsNullOrWhiteSpace(FormatOrcaSnapshotText(value)) || !string.IsNullOrWhiteSpace(FormatOrcaSnapshotText(summary));
        if (!hasCompactLabel) { return false; }
        return roleKey == "button" || roleKey == "check box" || roleKey == "combo box" || roleKey == "heading" || roleKey == "hyperlink" ||
            roleKey == "link" || roleKey == "menu item" || roleKey == "radio button" || roleKey == "tab item";
    }

    private static string[] MeaningfulOrcaActions(string[] actions) {
        List<string> list = new List<string>();
        if (actions == null) { return list.ToArray(); }
        foreach (string action in actions) {
            if (action != "Invoke" && action != "ScrollToVisible" && action != "ShowMenu") { list.Add(action); }
        }
        return list.ToArray();
    }

    private class OrcaTreeCapture {
        private readonly double frameX;
        private readonly double frameY;
        private readonly int maxNodes;
        private readonly int maxDepth;
        private readonly int textLimit;
        private readonly bool compactBrowserTabs;
        private readonly List<OrcaElementRecord> records = new List<OrcaElementRecord>();
        private readonly List<string> lines = new List<string>();
        private readonly HashSet<string> seen = new HashSet<string>();
        private readonly Dictionary<string, OrcaUiaNode> nodeCache = new Dictionary<string, OrcaUiaNode>();
        private readonly OrcaTruncation truncation;
        private int nextIndex;

        public OrcaTreeCapture(double frameX, double frameY, int maxNodes, int maxDepth, int textLimit, bool compactBrowserTabs) {
            this.frameX = frameX;
            this.frameY = frameY;
            this.maxNodes = maxNodes;
            this.maxDepth = maxDepth;
            this.textLimit = textLimit;
            this.compactBrowserTabs = compactBrowserTabs;
            this.truncation = new OrcaTruncation();
            this.truncation.truncated = false;
            this.truncation.maxNodes = maxNodes;
            this.truncation.maxDepth = maxDepth;
            this.truncation.maxDepthReached = false;
        }

        public OrcaTreeResult Capture(AutomationElement root) {
            VisitNode(root, 0);
            OrcaTreeResult result = new OrcaTreeResult();
            result.elements = records.ToArray();
            result.lines = lines.ToArray();
            result.truncation = truncation;
            return result;
        }

        private OrcaUiaNode Node(AutomationElement element) {
            int[] runtimeId;
            bool runtimeIdOk = true;
            try { runtimeId = element.GetRuntimeId(); } catch { runtimeId = new int[0]; runtimeIdOk = false; }
            if (runtimeId == null) { runtimeId = new int[0]; }
            string key = null;
            if (runtimeIdOk && runtimeId.Length > 0) {
                key = JoinOrcaRuntimeId(runtimeId);
                OrcaUiaNode found;
                if (nodeCache.TryGetValue(key, out found)) { return found; }
            }
            OrcaUiaNode node = ReadOrcaNode(element, textLimit, runtimeId, runtimeIdOk);
            if (key != null) { nodeCache[key] = node; }
            return node;
        }

        private List<AutomationElement> Children(AutomationElement element) {
            List<AutomationElement> children = new List<AutomationElement>();
            try {
                AutomationElementCollection found = element.FindAll(TreeScope.Children, Condition.TrueCondition);
                for (int i = 0; i < found.Count; i++) { children.Add(found[i]); }
            } catch { }
            return children;
        }

        private void VisitChildren(List<AutomationElement> children, int depth) {
            for (int i = 0; i < children.Count; i++) {
                if (records.Count >= maxNodes || depth > maxDepth) {
                    truncation.truncated = true;
                    if (depth > maxDepth) { truncation.maxDepthReached = true; }
                    lines.Add(new string('\t', depth) + "... " + (children.Count - i).ToString(CultureInfo.InvariantCulture) + " more not shown (snapshot limit)");
                    return;
                }
                VisitNode(children[i], depth);
            }
        }

        private void VisitNode(AutomationElement element, int depth) {
            OrcaUiaNode node = Node(element);
            string identity = node.RuntimeIdOk ? JoinOrcaRuntimeId(node.RuntimeId) : Guid.NewGuid().ToString();
            if (!seen.Add(identity)) { return; }
            OrcaElementRecord record = new OrcaElementRecord();
            record.index = nextIndex;
            record.runtimeId = node.RuntimeId;
            record.automationId = node.AutomationId ?? "";
            record.name = node.Name ?? "";
            record.controlType = node.ControlType ?? "";
            record.localizedControlType = node.LocalizedControlType ?? "";
            record.className = node.ClassName ?? "";
            record.value = node.Value ?? "";
            record.isSelected = node.IsSelected;
            record.isDisabled = !node.IsEnabled;
            record.nativeWindowHandle = node.NativeWindowHandle;
            record.actions = node.Actions ?? new string[0];
            record.frame = null;
            if (node.HasBounds && !double.IsNaN(node.BoundsX) && !double.IsNaN(node.BoundsY) && !double.IsNaN(node.BoundsWidth) && !double.IsNaN(node.BoundsHeight) &&
                !double.IsInfinity(node.BoundsX) && !double.IsInfinity(node.BoundsY) && !double.IsInfinity(node.BoundsWidth) && !double.IsInfinity(node.BoundsHeight) &&
                node.BoundsWidth > 0 && node.BoundsHeight > 0) {
                OrcaFrame frame = new OrcaFrame();
                frame.x = node.BoundsX - frameX;
                frame.y = node.BoundsY - frameY;
                frame.width = node.BoundsWidth;
                frame.height = node.BoundsHeight;
                record.frame = frame;
            }

            List<AutomationElement> children = Children(node.Element);
            string[] meaningfulActions = MeaningfulOrcaActions(record.actions);
            string title = string.IsNullOrWhiteSpace(record.name) ? record.automationId : record.name;
            string role = string.IsNullOrWhiteSpace(record.localizedControlType) ? record.controlType : record.localizedControlType;
            string roleKey = role.ToLowerInvariant();
            string genericSummary = null;
            bool genericRole = roleKey == "pane" || roleKey == "group" || roleKey == "custom" || roleKey == "unknown";
            if (genericRole && string.IsNullOrWhiteSpace(title) && string.IsNullOrWhiteSpace(record.value)) {
                string[] snippets = TextSnippets(node, 8, 4);
                if (snippets.Length >= 2 && PlainTextSubtree(node, 4)) { genericSummary = string.Join(" ", snippets); }
            }
            if (genericRole && string.IsNullOrWhiteSpace(title) && string.IsNullOrWhiteSpace(record.value) && meaningfulActions.Length == 0 && genericSummary == null && children.Count <= 1) {
                VisitChildren(children, depth);
                return;
            }

            records.Add(record);
            nextIndex++;

            string traits = record.isDisabled ? " (disabled)" : "";
            string line = (record.index.ToString(CultureInfo.InvariantCulture) + " " + role + traits + " " + FormatOrcaSnapshotText(title)).TrimEnd();
            line += FormatOrcaValueSegment(roleKey, title, record.value);
            if (!string.IsNullOrWhiteSpace(genericSummary) && genericSummary != title) {
                line += ", Text: " + FormatOrcaSnapshotText(genericSummary);
            } else if (roleKey == "row" || roleKey == "data item" || roleKey == "list item") {
                string rowSummary = string.Join(" ", TextSnippets(node, 6, 3));
                if (!string.IsNullOrWhiteSpace(rowSummary) && rowSummary != title) {
                    line += ", Text: " + FormatOrcaSnapshotText(rowSummary);
                }
            }
            if (meaningfulActions.Length > 0) {
                line += ", Secondary Actions: " + string.Join(", ", meaningfulActions);
            }
            lines.Add(new string('\t', depth) + line);

            if (!string.IsNullOrWhiteSpace(genericSummary) || TestOrcaSuppressChildren(roleKey, title, record.value, genericSummary ?? "")) { return; }
            int childLineStart = lines.Count;
            VisitChildren(children, depth + 1);
            if (compactBrowserTabs) { CompressBrowserTabs(records, lines, childLineStart, depth + 1); }
        }

        private string[] TextSnippets(OrcaUiaNode start, int limit, int depthLimit) {
            List<string> values = new List<string>();
            HashSet<string> seenValues = new HashSet<string>();
            VisitText(start, 0, limit, depthLimit, values, seenValues);
            return values.ToArray();
        }

        private void VisitText(OrcaUiaNode node, int depth, int limit, int depthLimit, List<string> values, HashSet<string> seenValues) {
            if (values.Count >= limit || depth > depthLimit) { return; }
            string role = node.LocalizedControlType ?? "";
            if (Regex.IsMatch(role, "text|link|label", RegexOptions.IgnoreCase)) {
                string[] raws = new string[] { node.Name, node.Value };
                foreach (string raw in raws) {
                    string value = Regex.Replace(raw ?? "", @"\s+", " ").Trim();
                    if (value.Length > 0 && seenValues.Add(value)) {
                        if (value.Length > 80) { value = value.Substring(0, 80) + "..."; }
                        values.Add(value);
                        if (values.Count >= limit) { return; }
                    }
                }
            }
            List<AutomationElement> children = Children(node.Element);
            foreach (AutomationElement child in children) {
                VisitText(Node(child), depth + 1, limit, depthLimit, values, seenValues);
                if (values.Count >= limit) { return; }
            }
        }

        private bool PlainTextSubtree(OrcaUiaNode start, int depthLimit) {
            bool sawText = false;
            bool allowed = VisitPlainText(start, 0, depthLimit, ref sawText);
            return allowed && sawText;
        }

        private bool VisitPlainText(OrcaUiaNode node, int depth, int depthLimit, ref bool sawText) {
            if (depth > depthLimit) { return false; }
            string roleKey = (node.LocalizedControlType ?? "").ToLowerInvariant();
            if (!(roleKey == "pane" || roleKey == "group" || roleKey == "custom" || roleKey == "unknown" || roleKey == "text" || roleKey == "link" || roleKey == "image")) { return false; }
            if (Regex.IsMatch(roleKey, "text|link")) { sawText = true; }
            if (MeaningfulOrcaActions(node.Actions).Length > 0) { return false; }
            List<AutomationElement> children = Children(node.Element);
            foreach (AutomationElement child in children) {
                if (!VisitPlainText(Node(child), depth + 1, depthLimit, ref sawText)) { return false; }
            }
            return true;
        }
    }

    private static bool IsDirectBrowserTabLine(string line, int depth) {
        string indent = new string('\t', depth);
        if (!line.StartsWith(indent, StringComparison.Ordinal)) { return false; }
        string text = line.Substring(indent.Length);
        if (text.StartsWith("\t", StringComparison.Ordinal)) { return false; }
        return Regex.IsMatch(text, @"^\d+ (page tab|tab item|tab)($|[ \(,])", RegexOptions.IgnoreCase);
    }

    private static int? RenderedElementIndex(string line, int depth) {
        string text = line.Substring(new string('\t', depth).Length);
        Match match = Regex.Match(text, @"^(\d+)");
        if (!match.Success) { return null; }
        int parsed;
        if (!int.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed)) { return null; }
        return parsed;
    }

    private static bool IsActiveBrowserTabLine(string line, int depth, Dictionary<int, OrcaElementRecord> byIndex) {
        if (line.Contains("(selected")) { return true; }
        int? recordIndex = RenderedElementIndex(line, depth);
        if (!recordIndex.HasValue || !byIndex.ContainsKey(recordIndex.Value)) { return false; }
        OrcaElementRecord record = byIndex[recordIndex.Value];
        return record.isSelected || FormatOrcaSnapshotText(record.value) == "1";
    }

    private static void CompressBrowserTabs(List<OrcaElementRecord> records, List<string> lines, int startLine, int depth) {
        List<int> tabLineIndexes = new List<int>();
        for (int lineIndex = startLine; lineIndex < lines.Count; lineIndex++) {
            if (IsDirectBrowserTabLine(lines[lineIndex], depth)) { tabLineIndexes.Add(lineIndex); }
        }
        if (tabLineIndexes.Count < 10) { return; }
        Dictionary<int, OrcaElementRecord> byIndex = new Dictionary<int, OrcaElementRecord>();
        foreach (OrcaElementRecord record in records) { byIndex[record.index] = record; }
        HashSet<int> active = new HashSet<int>();
        foreach (int lineIndex in tabLineIndexes) {
            if (IsActiveBrowserTabLine(lines[lineIndex], depth, byIndex)) { active.Add(lineIndex); }
        }
        if (active.Count == 0) { return; }
        HashSet<int> omitted = new HashSet<int>();
        int omittedCount = 0;
        int insertionIndex = tabLineIndexes[0];
        for (int i = tabLineIndexes.Count - 1; i >= 0; i--) {
            int lineIndex = tabLineIndexes[i];
            if (active.Contains(lineIndex)) { continue; }
            int? recordIndex = RenderedElementIndex(lines[lineIndex], depth);
            if (recordIndex.HasValue) { omitted.Add(recordIndex.Value); }
            lines.RemoveAt(lineIndex);
            omittedCount++;
        }
        if (omittedCount <= 0) { return; }
        for (int recordIndex = records.Count - 1; recordIndex >= 0; recordIndex--) {
            if (omitted.Contains(records[recordIndex].index)) { records.RemoveAt(recordIndex); }
        }
        lines.Insert(insertionIndex, new string('\t', depth) + "... " + omittedCount.ToString(CultureInfo.InvariantCulture) + " inactive browser tabs omitted");
    }

    public static OrcaTreeResult CaptureTree(AutomationElement root, double frameX, double frameY, int maxNodes, int maxDepth, int textLimit, bool compactBrowserTabs) {
        OrcaTreeCapture capture = new OrcaTreeCapture(frameX, frameY, maxNodes, maxDepth, textLimit, compactBrowserTabs);
        return capture.Capture(root);
    }

    // Element lookup used to run FindAll(Descendants) in PowerShell and compare runtime ids one by one.
    public static AutomationElement FindOrcaElementByRuntimeId(AutomationElement root, int[] runtimeId) {
        if (root == null) { return null; }
        try {
            AutomationElementCollection descendants = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            for (int i = 0; i < descendants.Count; i++) {
                AutomationElement candidate = descendants[i];
                int[] candidateId;
                try { candidateId = candidate.GetRuntimeId(); } catch { continue; }
                if (candidateId == null || runtimeId == null || candidateId.Length != runtimeId.Length) { continue; }
                bool same = true;
                for (int j = 0; j < candidateId.Length; j++) {
                    if (candidateId[j] != runtimeId[j]) { same = false; break; }
                }
                if (same) { return candidate; }
            }
        } catch { }
        return null;
    }
}
"@

[OrcaDesktopWin32]::InitializeAutomation()
# 业务原因：DPI 不一致会让窗口 frame、元素 frame 和鼠标坐标分属两套像素。
# 必须在任何窗口/坐标读取之前设置；线程级设置覆盖被宿主清单锁定的进程级设置。
$script:OrcaDpiAwareness = "unaware"
try { $script:OrcaDpiAwareness = [OrcaDesktopWin32]::InitializeDpiAwareness() } catch {}
try { [void][OrcaDesktopWin32]::EnablePerMonitorV2OnThread() } catch {}

$MaxNodes = 1200
$MaxDepth = 64
$TextLimit = 500
$EditReadbackLimit = 1048576
$MaxScreenshotPngBytes = 900000
$MaxScreenshotEdge = 1280
$MinScreenshotScale = 0.25
$JpegScreenshotQuality = 80
$ScreenshotScaleStep = 0.85
# Windows' own hung-window threshold, so a briefly busy app is not reported as hung; still far under the request timeout.
$WindowResponseTimeoutMilliseconds = 5000
# 密码管理器一律拒绝：无障碍树、截图和输入都可能暴露或改写凭据。
$BlockedAppFragments = @(
    "1password",
    "bitwarden",
    "dashlane",
    "enpass",
    "keepass",
    "keepersecurity",
    "keeper password",
    "lastpass",
    "msecure",
    "nordpass",
    "password safe",
    "proton pass",
    "protonpass",
    "roboform",
    "safeincloud",
    "sticky password",
    "zoho vault",
    "zohovault"
)
# 浏览器自身的密码页面与密码管理器站点：允许观察脱敏后的树，但拒绝截图和输入。
$SensitiveUrlFragments = @(
    "chrome://settings/passwords",
    "chrome://password-manager",
    "edge://settings/passwords",
    "brave://settings/passwords",
    "opera://settings/passwords",
    "vivaldi://settings/passwords",
    "arc://settings/passwords",
    "about:logins",
    "passwords.google.com",
    "1password.com",
    "bitwarden.com",
    "dashlane.com",
    "keepersecurity.com",
    "lastpass.com",
    "nordpass.com",
    "proton.me/pass",
    "enpass.io",
    "roboform.com"
)
$SensitiveTitleFragments = @(
    "password manager",
    "saved passwords",
    "password vault",
    "密码管理器",
    "已保存的密码"
)

# 业务原因：UWP/AppX 窗口归属 ApplicationFrameHost，而同一进程可能同时承载多个 UWP 应用；
# 记住某个名称或某次启动解析到的具体窗口，后续调用才不会退回 z 序上的主窗口。
$script:OrcaTargetWindowHints = @{}
# 业务原因：被启动的可执行文件（例如 calc.exe 存根）交给真实应用后会退出；
# 因此按原查询名（calc.exe）仍要能找回本 sidecar 启动的那个窗口。
$script:OrcaLaunchedApps = @{}

$MouseEvents = @{
    LeftDown = 0x0002
    LeftUp = 0x0004
    RightDown = 0x0008
    RightUp = 0x0010
    MiddleDown = 0x0020
    MiddleUp = 0x0040
    Wheel = 0x0800
    HorizontalWheel = 0x01000
}

function Write-OrcaJson($Payload) {
    $Payload | ConvertTo-Json -Depth 100 -Compress
}

function New-OrcaFrame([double]$X, [double]$Y, [double]$Width, [double]$Height) {
    if ($Width -le 0 -or $Height -le 0) { return $null }
    [pscustomobject]@{ x = $X; y = $Y; width = $Width; height = $Height }
}

function Read-OrcaOperation([string]$Path) {
    Get-Content -Raw -Encoding UTF8 -Path $Path | ConvertFrom-Json
}

function ConvertTo-OrcaLParam([int]$X, [int]$Y) {
    [IntPtr]((($Y -band 0xffff) -shl 16) -bor ($X -band 0xffff))
}

function ConvertTo-OrcaWheelParam([int]$Delta) {
    [IntPtr](($Delta -band 0xffff) -shl 16)
}

function Get-OrcaWindowProcesses {
    @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object ProcessName, Id)
}

# 记录"名称/启动 → 具体窗口"的解析结果；按进程保存，避免多窗口宿主下次退回主窗口。
function Set-OrcaTargetWindowHint([int]$ProcessId, [IntPtr]$Handle) {
    if ($Handle -eq [IntPtr]::Zero) { return }
    $script:OrcaTargetWindowHints[$ProcessId] = [pscustomobject]@{
        handle = $Handle
        title = [OrcaDesktopWin32]::GetWindowTitle($Handle)
    }
}

function Get-OrcaTargetWindowHint([int]$ProcessId) {
    if (-not $script:OrcaTargetWindowHints.ContainsKey($ProcessId)) { return [IntPtr]::Zero }
    $hint = $script:OrcaTargetWindowHints[$ProcessId]
    $handle = [IntPtr]$hint.handle
    # 句柄被回收或标题已变化时，缓存不再可信；丢弃它，不要继续操作旧窗口。
    if ([OrcaDesktopWin32]::IsTargetWindow($handle, $ProcessId) -and
        [OrcaDesktopWin32]::GetWindowTitle($handle) -eq $hint.title) {
        return $handle
    }
    $script:OrcaTargetWindowHints.Remove($ProcessId)
    [IntPtr]::Zero
}

# 按标题查找可见的顶层 UWP 外框窗口，并返回真正拥有该窗口的进程。
function Find-OrcaApplicationFrameWindowByTitle([string]$Needle) {
    foreach ($handle in [OrcaDesktopWin32]::GetTopLevelWindows("ApplicationFrameWindow")) {
        $title = [OrcaDesktopWin32]::GetWindowTitle($handle)
        if ([string]::IsNullOrWhiteSpace($title)) { continue }
        if ($title -ieq $Needle -or $title -ilike "*$Needle*") {
            $owner = [uint32]0
            [void][OrcaDesktopWin32]::GetWindowThreadProcessId($handle, [ref]$owner)
            if ($owner -ne 0) {
                return [pscustomobject]@{ handle = $handle; processId = [int]$owner; title = $title }
            }
        }
    }
    $null
}

function New-OrcaLaunchTarget($Process, [IntPtr]$WindowHandle = [IntPtr]::Zero, [bool]$Launched = $true) {
    [pscustomobject]@{ Process = $Process; WindowHandle = $WindowHandle; Launched = $Launched }
}

function Set-OrcaRememberedLaunch([string]$ProcessName, $Target, [string]$ExecutablePath = "") {
    $key = $ProcessName.Trim().ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($key) -or $Target.WindowHandle -eq [IntPtr]::Zero) { return }
    $script:OrcaLaunchedApps[$key] = [pscustomobject]@{
        processId = [int]$Target.Process.Id
        handle = [IntPtr]$Target.WindowHandle
        title = [OrcaDesktopWin32]::GetWindowTitle([IntPtr]$Target.WindowHandle)
        executable = $ExecutablePath
    }
}

# 本 sidecar 之前启动留下的窗口；只有进程、句柄和标题都仍然一致才可信。
function Get-OrcaRememberedLaunch([string]$ProcessName, [string]$ExecutablePath = "") {
    $key = $ProcessName.Trim().ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($key) -or -not $script:OrcaLaunchedApps.ContainsKey($key)) { return $null }
    $entry = $script:OrcaLaunchedApps[$key]
    if (-not [string]::IsNullOrEmpty($ExecutablePath) -and [string]$entry.executable -ine $ExecutablePath) { return $null }
    $process = Get-Process -Id ([int]$entry.processId) -ErrorAction SilentlyContinue
    $handle = [IntPtr]$entry.handle
    if ($null -eq $process -or -not [OrcaDesktopWin32]::IsTargetWindow($handle, [int]$entry.processId) -or
        [OrcaDesktopWin32]::GetWindowTitle($handle) -ne $entry.title) {
        $script:OrcaLaunchedApps.Remove($key)
        return $null
    }
    New-OrcaLaunchTarget $process $handle $false
}

function Get-OrcaApplicationFrameWindowSet {
    $set = New-Object 'System.Collections.Generic.HashSet[Int64]'
    foreach ($handle in [OrcaDesktopWin32]::GetTopLevelWindows("ApplicationFrameWindow")) {
        [void]$set.Add($handle.ToInt64())
    }
    ,$set
}

function Find-OrcaNewApplicationFrameWindow($BeforeHandles) {
    foreach ($handle in [OrcaDesktopWin32]::GetTopLevelWindows("ApplicationFrameWindow")) {
        if ($BeforeHandles.Contains($handle.ToInt64())) { continue }
        # 正在销毁的外框窗口没有标题；真实应用的外框会带显示名。
        $title = [OrcaDesktopWin32]::GetWindowTitle($handle)
        if ([string]::IsNullOrWhiteSpace($title)) { continue }
        $owner = [uint32]0
        [void][OrcaDesktopWin32]::GetWindowThreadProcessId($handle, [ref]$owner)
        if ($owner -eq 0) { continue }
        $process = Get-Process -Id ([int]$owner) -ErrorAction SilentlyContinue
        if ($null -eq $process -or $process.ProcessName -ne "ApplicationFrameHost") { continue }
        return New-OrcaLaunchTarget $process $handle $true
    }
    $null
}

function Find-OrcaProcess([string]$Query) {
    $needle = ""
    if ($null -ne $Query) { $needle = $Query.Trim() }
    if ([string]::IsNullOrWhiteSpace($needle)) { throw 'appNotFound("")' }
    $byPid = $needle.StartsWith("pid:", [System.StringComparison]::OrdinalIgnoreCase)
    if ($byPid) {
        $needle = $needle.Substring(4)
    }

    $parsedProcessId = 0
    $processes = Get-OrcaWindowProcesses
    if ([int]::TryParse($needle, [ref]$parsedProcessId)) {
        $match = $processes | Where-Object { $_.Id -eq $parsedProcessId } | Select-Object -First 1
        if ($null -ne $match) {
            Assert-OrcaProcessAllowed $match
            return $match
        }
    }
    # Why: a pid: query names one process; matching its digits against window titles would pick another app.
    if ($byPid) { throw "appNotFound(`"$Query`")" }

    $processNeedle = $needle
    if ($processNeedle.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)) {
        $processNeedle = $processNeedle.Substring(0, $processNeedle.Length - 4)
    }

    # Process names decide first. A title containing the query must not select a different app
    # whose process name merely starts with it (notepad must not resolve to notepad++).
    $match = $processes | Where-Object {
        $_.ProcessName -ieq $processNeedle -or
        "$($_.ProcessName).exe" -ieq $needle
    } | Select-Object -First 1
    if ($null -eq $match) {
        $match = $processes | Where-Object {
            $_.MainWindowTitle -ieq $needle -or
            (($_.MainWindowTitle -ilike "*$needle*") -and
                -not ($_.ProcessName -ine $processNeedle -and $_.ProcessName -ilike "$processNeedle*"))
        } | Select-Object -First 1
    }
    if ($null -ne $match) {
        # 按标题命中时只对应一个窗口；即使该进程的另一个窗口在前台也要记住它。
        if (-not [string]::IsNullOrWhiteSpace($match.MainWindowTitle) -and
            ($match.MainWindowTitle -ieq $needle -or $match.MainWindowTitle -ilike "*$needle*")) {
            Set-OrcaTargetWindowHint ([int]$match.Id) ([IntPtr]$match.MainWindowHandle)
        }
        Assert-OrcaProcessAllowed $match
        return $match
    }

    # 业务原因：UWP/AppX 应用自己的进程没有可见窗口，启动用的存根（calc.exe）还会退出；
    # 可见窗口归 ApplicationFrameHost 所有，因此依次按本次启动记录、外框标题来解析。
    $remembered = Get-OrcaRememberedLaunch $processNeedle
    if ($null -ne $remembered) {
        Assert-OrcaProcessAllowed $remembered.Process ([OrcaDesktopWin32]::GetWindowTitle($remembered.WindowHandle))
        Set-OrcaTargetWindowHint ([int]$remembered.Process.Id) $remembered.WindowHandle
        return $remembered.Process
    }
    $frame = Find-OrcaApplicationFrameWindowByTitle $needle
    if ($null -ne $frame) {
        $ownerProcess = Get-Process -Id $frame.processId -ErrorAction SilentlyContinue
        if ($null -ne $ownerProcess -and $ownerProcess.ProcessName -eq "ApplicationFrameHost") {
            Assert-OrcaProcessAllowed $ownerProcess $frame.title
            Set-OrcaTargetWindowHint $frame.processId $frame.handle
            return $ownerProcess
        }
    }

    throw "appNotFound(`"$Query`")"
}

function Assert-OrcaProcessAllowed($Process, [string]$WindowTitle = "") {
    $values = @($Process.ProcessName, $Process.MainWindowTitle, $WindowTitle) | ForEach-Object { ([string]$_).ToLowerInvariant() }
    foreach ($fragment in $BlockedAppFragments) {
        foreach ($value in $values) {
            if ($value.Contains($fragment)) {
                throw "appBlocked(`"$($Process.ProcessName)`")"
            }
        }
    }
}

function Test-OrcaBrowserProcess($Process) {
    $name = ([string]$Process.ProcessName).ToLowerInvariant()
    $browserProcesses = @(
        "arc",
        "brave",
        "chrome",
        "chromium",
        "firefox",
        "librewolf",
        "msedge",
        "opera",
        "vivaldi",
        "zen"
    )
    $browserProcesses -contains $name
}

# 所有看起来像地址栏的编辑框取值；页面里的搜索框也可能叫“搜索”，所以全部返回，
# 由调用方逐个比对密码页，而不是只信第一个。
function Get-OrcaBrowserUrls($RootElement) {
    $urls = New-Object System.Collections.Generic.List[string]
    try {
        $condition = New-Object Windows.Automation.PropertyCondition(
            [Windows.Automation.AutomationElement]::ControlTypeProperty,
            [Windows.Automation.ControlType]::Edit
        )
        $edits = $RootElement.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
        for ($i = 0; $i -lt $edits.Count; $i++) {
            $element = $edits.Item($i)
            $name = Get-OrcaProperty $element "Name"
            $automationId = Get-OrcaProperty $element "AutomationId"
            $className = Get-OrcaProperty $element "ClassName"
            $looksLikeAddress = ($name -match "(?i)address|url|地址|网址|搜索") -or
                ($automationId -match "(?i)address|omnibox") -or
                ($className -match "(?i)omnibox")
            if (-not $looksLikeAddress) { continue }
            try {
                $pattern = $element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
                $value = [string]$pattern.Current.Value
                if (-not [string]::IsNullOrWhiteSpace($value) -and -not $urls.Contains($value)) {
                    $urls.Add($value)
                }
            } catch {}
        }
    } catch {}
    $urls.ToArray()
}

# URL 命中密码页/密码管理器站点时返回原因；普通 URL 返回 $null。
function Get-OrcaSensitiveUrlReason([string]$Url) {
    if ([string]::IsNullOrWhiteSpace($Url)) { return $null }
    $lowerUrl = $Url.ToLowerInvariant()
    foreach ($fragment in $SensitiveUrlFragments) {
        if ($lowerUrl.Contains($fragment)) { return "browser password page '$fragment'" }
    }
    $null
}

# 密码管理器或浏览器密码页的拦截原因；普通窗口返回 $null。
function Get-OrcaSensitiveTargetReason($Process, $RootElement, [string]$WindowTitle) {
    $values = @(
        [string]$Process.ProcessName,
        [string]$Process.MainWindowTitle,
        [string]$WindowTitle,
        (Get-OrcaAppName $Process)
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.ToLowerInvariant() }
    foreach ($fragment in $BlockedAppFragments) {
        foreach ($value in $values) {
            if ($value.Contains($fragment)) { return "password manager app '$fragment'" }
        }
    }
    # 只有浏览器才按页面识别，避免普通应用标题里的“password manager”误伤。
    if (-not (Test-OrcaBrowserProcess $Process)) { return $null }
    foreach ($fragment in $SensitiveTitleFragments) {
        foreach ($value in $values) {
            if ($value.Contains($fragment)) { return "browser password page '$fragment'" }
        }
    }
    foreach ($url in @(Get-OrcaBrowserUrls $RootElement)) {
        $reason = Get-OrcaSensitiveUrlReason $url
        if ($null -ne $reason) { return $reason }
    }
    $null
}

# 枚举所有显示器。index 与 GetMonitorIndex 采用同一 EnumDisplayMonitors 顺序；id 用于设置持久化，
# 拔插显示器后 index 会重排，而 \\.\DISPLAYn 相对稳定。
function Get-OrcaMonitors {
    $results = New-Object System.Collections.Generic.List[object]
    $handles = [OrcaDesktopWin32]::GetMonitorHandles()
    for ($i = 0; $i -lt $handles.Count; $i++) {
        $metrics = [OrcaDesktopWin32]::GetMonitorMetrics($handles[$i])
        if ($null -eq $metrics) { continue }
        $deviceId = [OrcaDesktopWin32]::GetMonitorDeviceForHandle($handles[$i])
        if ([string]::IsNullOrWhiteSpace([string]$deviceId)) { $deviceId = "DISPLAY$($i + 1)" }
        $dpi = [int]$metrics[9]
        $results.Add([pscustomobject]@{
            index = $i
            id = [string]$deviceId
            primary = ($metrics[8] -ne 0)
            x = $metrics[0]
            y = $metrics[1]
            width = $metrics[2] - $metrics[0]
            height = $metrics[3] - $metrics[1]
            workArea = New-OrcaFrame $metrics[4] $metrics[5] ($metrics[6] - $metrics[4]) ($metrics[7] - $metrics[5])
            dpi = if ($dpi -gt 0) { $dpi } else { $null }
            scale = if ($dpi -gt 0) { [Math]::Round($dpi / 96.0, 2) } else { $null }
        })
    }
    $results.ToArray()
}

# 窗口所在显示器序号、设备 id、显示器/工作区范围（虚拟屏幕像素）与有效 DPI，供解析坐标和排查缩放问题。
function Get-OrcaWindowScreenInfo([IntPtr]$Handle) {
    $screenIndex = $null
    $dpi = 0
    $monitorBounds = $null
    $workArea = $null
    $monitorId = $null
    $primary = $null
    try {
        $index = [OrcaDesktopWin32]::GetMonitorIndex($Handle)
        if ($index -ge 0) { $screenIndex = $index }
    } catch {}
    try {
        $metrics = [OrcaDesktopWin32]::GetMonitorMetricsForWindow($Handle)
        if ($null -ne $metrics) {
            $monitorBounds = New-OrcaFrame $metrics[0] $metrics[1] ($metrics[2] - $metrics[0]) ($metrics[3] - $metrics[1])
            $workArea = New-OrcaFrame $metrics[4] $metrics[5] ($metrics[6] - $metrics[4]) ($metrics[7] - $metrics[5])
            $primary = ($metrics[8] -ne 0)
            $dpi = [int]$metrics[9]
        }
    } catch {}
    if ($dpi -le 0) { try { $dpi = [OrcaDesktopWin32]::GetWindowDpi($Handle) } catch { $dpi = 0 } }
    try { $monitorId = [OrcaDesktopWin32]::GetMonitorDeviceForWindow($Handle) } catch { $monitorId = $null }
    [pscustomobject]@{
        screenIndex = $screenIndex
        monitorId = if ([string]::IsNullOrWhiteSpace([string]$monitorId)) { $null } else { [string]$monitorId }
        primary = $primary
        dpi = $dpi
        scale = if ($dpi -gt 0) { [Math]::Round($dpi / 96.0, 2) } else { $null }
        monitorBounds = $monitorBounds
        workArea = $workArea
    }
}

# 用户在设置里允许的显示器 id；空列表/缺省表示所有显示器。
function Get-OrcaAllowedMonitorIds($AllowedMonitors) {
    if ($null -eq $AllowedMonitors) { return @() }
    @($AllowedMonitors | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) } | ForEach-Object { [string]$_ })
}

function Test-OrcaMonitorAllowed([IntPtr]$Handle, $AllowedMonitors) {
    $allowed = @(Get-OrcaAllowedMonitorIds $AllowedMonitors)
    if ($allowed.Count -eq 0) { return $true }
    $screen = Get-OrcaWindowScreenInfo $Handle
    if ([string]::IsNullOrWhiteSpace([string]$screen.monitorId)) { return $false }
    return $allowed -contains [string]$screen.monitorId
}

# 拒绝时给出设备名，Agent 才能让用户去设置里勾选对应显示器。
function Assert-OrcaMonitorAllowed([IntPtr]$Handle, $AllowedMonitors) {
    $allowed = @(Get-OrcaAllowedMonitorIds $AllowedMonitors)
    if ($allowed.Count -eq 0) { return }
    $screen = Get-OrcaWindowScreenInfo $Handle
    $id = [string]$screen.monitorId
    if (-not [string]::IsNullOrWhiteSpace($id) -and ($allowed -contains $id)) { return }
    $name = if ([string]::IsNullOrWhiteSpace($id)) { "unknown" } else { $id }
    throw "monitor_not_allowed: the target window is on display '$name', which is outside the user's allowed monitor scope; nothing was sent. Ask the user to include that display in Settings > 桌面控制, or act on a window on an allowed display."
}

# 进程的全部可操作顶层窗口。UWP 的窗口属于 ApplicationFrameHost，可能同时承载多个应用，
# 只返回本次解析到的外框窗口，避免把别的 UWP 应用当成同一个应用。
function Get-OrcaProcessTargetWindows($Process) {
    if ($null -eq $Process) { return @() }
    if ($Process.ProcessName -eq "ApplicationFrameHost") {
        $hint = Get-OrcaTargetWindowHint ([int]$Process.Id)
        if ($hint -ne [IntPtr]::Zero) { return @($hint) }
        $main = [OrcaDesktopWin32]::FindMainTargetWindow([int]$Process.Id)
        if ($main -ne [IntPtr]::Zero) { return @($main) }
        return @()
    }
    @([OrcaDesktopWin32]::GetProcessTargetWindows([int]$Process.Id))
}

# Why: MainWindowHandle is a z-order guess that moves to a tooltip or another window, so the id the agent holds is the window.
# allowedMonitors 是用户设置的显示器范围；解析窗口后立即校验，范围外不读取、不输入。
function Resolve-OrcaTargetWindow($Process, $WindowId, $WindowIndex, $AllowedMonitors = $null) {
    if ($null -ne $WindowIndex -and [int]$WindowIndex -ne 0) {
        throw "windowNotFound(`"$WindowIndex`")"
    }
    $handle = [IntPtr]::Zero
    if ($null -ne $WindowId) {
        $handle = [IntPtr][int64]$WindowId
        if (-not [OrcaDesktopWin32]::IsTargetWindow($handle, [int]$Process.Id)) {
            throw "windowNotFound(`"$WindowId`")"
        }
    } else {
        # 业务原因：同一宿主进程可能拥有多个窗口；已记住的解析结果优先于 z 序主窗口。
        $handle = Get-OrcaTargetWindowHint ([int]$Process.Id)
        if ($handle -eq [IntPtr]::Zero) {
            $handle = [OrcaDesktopWin32]::FindMainTargetWindow([int]$Process.Id)
        }
        if ($handle -eq [IntPtr]::Zero) {
            throw "No top-level UI Automation window is available for $($Process.ProcessName)."
        }
    }
    Assert-OrcaProcessAllowed $Process ([OrcaDesktopWin32]::GetWindowTitle($handle))
    Assert-OrcaMonitorAllowed $handle $AllowedMonitors
    $handle
}

function Get-OrcaRootElement($Process, [IntPtr]$WindowHandle) {
    if ([OrcaDesktopWin32]::IsWindowHung($WindowHandle, $WindowResponseTimeoutMilliseconds)) {
        throw "window_not_responding: $(Get-OrcaAppName $Process) is not responding; nothing was read from or sent to it"
    }
    [Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
}

function Assert-OrcaInputAllowed($Process) {
    $targetLevel = [OrcaDesktopWin32]::GetProcessIntegrityLevel([int]$Process.Id)
    $ownLevel = [OrcaDesktopWin32]::GetProcessIntegrityLevel($PID)
    # Why: UIPI silently drops input to a higher-integrity process; unknown levels proceed as before.
    if ($targetLevel -lt 0 -or $ownLevel -lt 0 -or $targetLevel -le $ownLevel) { return }
    throw "target_elevated: $(Get-OrcaAppName $Process) runs as administrator, so Windows blocks input to it from this app; no input was sent"
}

function Get-OrcaWindowFrame([IntPtr]$WindowHandle, $RootElement) {
    $rect = New-Object OrcaDesktopWin32+RECT
    if ([OrcaDesktopWin32]::GetWindowRect($WindowHandle, [ref]$rect)) {
        return New-OrcaFrame $rect.Left $rect.Top ($rect.Right - $rect.Left) ($rect.Bottom - $rect.Top)
    }

    try {
        $bounds = $RootElement.Current.BoundingRectangle
        if (-not $bounds.IsEmpty) {
            return New-OrcaFrame $bounds.X $bounds.Y $bounds.Width $bounds.Height
        }
    } catch {}
    $null
}

function Get-OrcaAppName($Process) {
    if ($Process.ProcessName -eq "ApplicationFrameHost" -and -not [string]::IsNullOrWhiteSpace($Process.MainWindowTitle)) {
        return [string]$Process.MainWindowTitle
    }
    [string]$Process.ProcessName
}

function New-OrcaAppRecord($Process, [string]$WindowTitle = "") {
    # 业务原因：ApplicationFrameHost 同时承载多个 UWP 应用；用已解析窗口的标题命名本次记录，
    # 而 Process.MainWindowTitle 可能描述的是另一个被承载的应用。
    $name = Get-OrcaAppName $Process
    if ($Process.ProcessName -eq "ApplicationFrameHost" -and -not [string]::IsNullOrWhiteSpace($WindowTitle)) {
        $name = $WindowTitle
    }
    [pscustomobject]@{
        name = $name
        bundleIdentifier = $Process.ProcessName
        bundleId = $Process.ProcessName
        pid = [int]$Process.Id
    }
}

function Invoke-OrcaWindowPatternActivation($RootElement) {
    # Why: reapplying the current visual state lets the window's provider activate it when Windows refuses our raise (agent-desktop #651).
    # Only for maximized windows: re-applying Normal restores a snapped window's pre-snap size.
    try {
        $pattern = $RootElement.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
        $maximized = [Windows.Automation.WindowVisualState]::Maximized
        if ($pattern.Current.WindowVisualState -eq $maximized) { $pattern.SetWindowVisualState($maximized) }
    } catch {}
}

# Brings only the target window to the front; returns $null once it is the foreground window, otherwise why not.
function Restore-OrcaWindow([IntPtr]$Handle, $RootElement) {
    if ([OrcaDesktopWin32]::IsWindowCloaked($Handle)) {
        return "it is on another virtual desktop, and raising it would switch the user's desktop"
    }
    # Why: SW_RESTORE also un-maximizes, which moves the frame the agent targeted.
    if ([OrcaDesktopWin32]::IsIconic($Handle)) {
        [void][OrcaDesktopWin32]::ShowWindow($Handle, 9)
    }
    if (Test-OrcaWindowFocused $Handle) { return $null }
    # Why: Windows often refuses a background process's raise; after one refusal try the UIA route, then one more raise.
    [void][OrcaDesktopWin32]::SetForegroundWindow($Handle)
    if (Wait-OrcaWindowFocused $Handle 250) { return $null }
    Invoke-OrcaWindowPatternActivation $RootElement
    if (Wait-OrcaWindowFocused $Handle 250) { return $null }
    [void][OrcaDesktopWin32]::SetForegroundWindow($Handle)
    if (Wait-OrcaWindowFocused $Handle 250) { return $null }
    "Windows refused to bring it to the front"
}

function Test-OrcaTargetTookForeground([IntPtr]$Before, $Process) {
    $after = [OrcaDesktopWin32]::GetForegroundWindow()
    if ($after -eq $Before) { return $false }
    $owner = [uint32]0
    [void][OrcaDesktopWin32]::GetWindowThreadProcessId($after, [ref]$owner)
    $owner -eq $Process.Id
}

function Test-OrcaWindowFocused([IntPtr]$WindowHandle) {
    [OrcaDesktopWin32]::GetForegroundWindow() -eq $WindowHandle
}

function Wait-OrcaWindowFocused([IntPtr]$WindowHandle, [int]$TimeoutMilliseconds) {
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
        if (Test-OrcaWindowFocused $WindowHandle) { return $true }
        Start-Sleep -Milliseconds 50
    }
    Test-OrcaWindowFocused $WindowHandle
}

function Assert-OrcaKeyboardFocus([IntPtr]$WindowHandle, $Operation, $RestoreFailure = $null, $Process = $null) {
    if (Test-OrcaWindowFocused $WindowHandle) { return }
    if ([bool]$Operation.restoreWindow) {
        $reason = if ($null -ne $RestoreFailure) { " ($RestoreFailure)" } else { "" }
        throw "window_not_focused: keyboard input requires the target window to be focused; restoreWindow was requested but the target window is still not focused$reason, so nothing was sent; ask the user to bring it forward or check desktop permissions"
    }
    $verb = ([string]$Operation.tool) -replace "_", "-"
    $alternative = if ($Operation.tool -in @("type_text", "paste_text")) {
        "To enter text in the background, use type-text --element-index <field> or set-value."
    } else {
        "To press a button in the background, click it with click --element-index; to enter text, use type-text --element-index <field>."
    }
    throw (New-OrcaForegroundRefusal $Process "$verb sends keys, which go only to the window in front" $alternative "takes the user's keyboard")
}

# Raises the target for real mouse input, then returns its frame read after the raise (restoring moves it).
function Restore-OrcaPointerWindow($Process, [IntPtr]$WindowHandle, $RootElement) {
    $failure = Restore-OrcaWindow $WindowHandle $RootElement
    if ($null -ne $failure) {
        throw "window_not_focused: restoreWindow was requested but $(Get-OrcaAppName $Process) did not come to the front ($failure); no pointer input was sent"
    }
    Get-OrcaWindowFrame $WindowHandle $RootElement
}

function New-OrcaForegroundRefusal($Process, [string]$Need, [string]$Alternative = "", [string]$Takes = "moves the user's pointer") {
    $hint = if ([string]::IsNullOrEmpty($Alternative)) { "" } else { " $Alternative" }
    "background_unavailable: $Need, which on Windows brings $(Get-OrcaAppName $Process) to the front and $Takes; nothing was sent.$hint Ask the user before retrying with --restore-window."
}

function Get-OrcaCursorPosition {
    $point = New-Object OrcaDesktopWin32+POINT
    if ([OrcaDesktopWin32]::GetCursorPos([ref]$point)) { return $point }
    $null
}

function Restore-OrcaCursorPosition($Point) {
    if ($null -eq $Point) { return }
    # Why: injected input is handled asynchronously and apps read the live cursor while handling it (context menus, hover);
    # Windows gives no signal when they are done.
    Start-Sleep -Milliseconds 200
    [void][OrcaDesktopWin32]::SetCursorPos($Point.X, $Point.Y)
}

function Get-OrcaElementFrame($Element, $WindowFrame) {
    try {
        $bounds = $Element.Current.BoundingRectangle
        if ($bounds.IsEmpty) { return $null }
        if ($null -eq $WindowFrame) {
            return New-OrcaFrame $bounds.X $bounds.Y $bounds.Width $bounds.Height
        }
        New-OrcaFrame ($bounds.X - $WindowFrame.x) ($bounds.Y - $WindowFrame.y) $bounds.Width $bounds.Height
    } catch {
        $null
    }
}

function Get-OrcaProperty($Element, [string]$Name) {
    try { [string]$Element.Current.$Name } catch { "" }
}

function Get-OrcaRuntimeId($Element) {
    try { @($Element.GetRuntimeId()) } catch { @() }
}

function Test-OrcaSensitiveElement($Element) {
    try {
        if ($Element.Current.IsPassword) { return $true }
    } catch {}
    $controlType = try { [string]$Element.Current.ControlType.ProgrammaticName } catch { "" }
    $parts = @(
        (Get-OrcaProperty $Element "LocalizedControlType"),
        $controlType,
        (Get-OrcaProperty $Element "Name"),
        (Get-OrcaProperty $Element "AutomationId"),
        (Get-OrcaProperty $Element "ClassName")
    )
    $haystack = (($parts -join " ") -replace "\s+", " ").ToLowerInvariant()
    foreach ($term in @("password", "passcode", "passphrase", "secret", "one-time code", "one-time password", "verification code", "recovery code")) {
        if ($haystack.Contains($term)) { return $true }
    }
    $haystack -match "(^|[^a-z0-9])pin([^a-z0-9]|$)"
}

function Get-OrcaValueText($Element) {
    try {
        if (Test-OrcaSensitiveElement $Element) { return "[redacted]" }
        $pattern = $Element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $rawValue = $pattern.Current.Value
        $text = if ($null -eq $rawValue) { "" } else { [string]$rawValue }
        if ($text.Length -gt $TextLimit) { return $text.Substring(0, $TextLimit) + "..." }
        $text
    } catch {
        ""
    }
}

function Test-OrcaNativeClass([string]$ClassName, [string]$BaseClass) {
    # Why: WinForms controls are superclasses named WindowsForms10.<BASE>.app..., and answer the base class's messages.
    $ClassName -match "^(?:WindowsForms\d+\.)?(?:$BaseClass)(?:\.|$)"
}

function Test-OrcaEditClass([string]$ClassName) {
    # Why: user32 edits and RichEdit answer EM_ and WM_GETTEXT messages from other processes.
    Test-OrcaNativeClass $ClassName "Edit|RichEdit\w*"
}

# Only for elements Get-OrcaValueText left empty, so never a sensitive one (it answers "[redacted]" for those).
function Get-OrcaEditValueText([IntPtr]$Handle) {
    # Why: the client-side edit proxy gives a multiline edit (Notepad's document) no ValuePattern, so its text is read directly.
    $text = [OrcaDesktopWin32]::GetEditText($Handle, $TextLimit + 1)
    if ($null -eq $text) { return "" }
    if ($text.Length -gt $TextLimit) { return $text.Substring(0, $TextLimit) + "..." }
    $text
}

function Get-OrcaNativeEdit($Element, $Process) {
    $className = Get-OrcaProperty $Element "ClassName"
    if (-not (Test-OrcaEditClass $className)) { return $null }
    $handle = try { [IntPtr][int64]$Element.Current.NativeWindowHandle } catch { [IntPtr]::Zero }
    if ($handle -eq [IntPtr]::Zero) { return $null }
    [pscustomobject]@{
        handle = $handle
        processId = [int]$Process.Id
        rich = $className -match "RichEdit"
        sensitive = Test-OrcaSensitiveElement $Element
    }
}

function Assert-OrcaWindowOwner([IntPtr]$Handle, [int]$ProcessId) {
    # Why: a window handle can be recycled for another process between the tree read and the message.
    $owner = [uint32]0
    if ([OrcaDesktopWin32]::IsWindow($Handle)) {
        [void][OrcaDesktopWin32]::GetWindowThreadProcessId($Handle, [ref]$owner)
    }
    if ($owner -ne $ProcessId) {
        throw "stale element: the control's window no longer belongs to the target app; run get-app-state again and use a fresh element index"
    }
}

# The element's own window when it is a native control of BaseClass owned by the target process.
function Get-OrcaNativeControl($Element, $Process, [string]$BaseClass) {
    if (-not (Test-OrcaNativeClass (Get-OrcaProperty $Element "ClassName") $BaseClass)) { return $null }
    $handle = try { [IntPtr][int64]$Element.Current.NativeWindowHandle } catch { [IntPtr]::Zero }
    if ($handle -eq [IntPtr]::Zero) { return $null }
    Assert-OrcaWindowOwner $handle ([int]$Process.Id)
    $handle
}

function ConvertTo-OrcaEditNewlines([string]$Text, [bool]$Collapse) {
    $normalized = $Text -replace "`r`n|`r", "`n"
    if ($Collapse) { return $normalized }
    $normalized -replace "`n", "`r`n"
}

function Invoke-OrcaEditTextInsertion($Edit, [int]$Index, [string]$Text, [switch]$ReplaceAll) {
    Assert-OrcaWindowOwner $Edit.handle $Edit.processId
    $style = [OrcaDesktopWin32]::GetWindowLong($Edit.handle, -16)
    if (($style -band 0x0800) -ne 0) { throw "element $Index text is not settable: the field is read-only" }
    $insert = ConvertTo-OrcaEditNewlines $Text $false
    $before = if ($Edit.sensitive) { $null } else { [OrcaDesktopWin32]::GetEditText($Edit.handle, $EditReadbackLimit) }
    $selection = [OrcaDesktopWin32]::GetEditSelection($Edit.handle)
    # Why: an edit cuts text past its EM_SETLIMITTEXT limit, which would leave a partial write; refuse it untouched instead.
    $limit = [OrcaDesktopWin32]::SendControlMessage($Edit.handle, 0x00D5, [IntPtr]::Zero, [IntPtr]::Zero)
    if ($null -ne $limit -and $limit -gt 0) {
        # Why: RichEdit counts a line break as one character, so its lengths are compared without CRLF.
        # Why: a readback cut at the read limit holds only a prefix, so the field reports its own length then.
        $current = if ($null -ne $before -and $before.Length -lt $EditReadbackLimit) { (ConvertTo-OrcaEditNewlines $before $Edit.rich).Length } else { [OrcaDesktopWin32]::SendControlMessage($Edit.handle, 0x000E, [IntPtr]::Zero, [IntPtr]::Zero) }
        $replaced = if ($ReplaceAll) { $current } elseif ($null -ne $selection) { [Math]::Abs($selection[1] - $selection[0]) } else { 0 }
        $length = $current - $replaced + (ConvertTo-OrcaEditNewlines $Text $Edit.rich).Length
        if ($null -ne $current -and $length -gt $limit) { throw "element $Index text is not settable: the result would be $length characters, past the field's $limit-character limit" }
    }
    Assert-OrcaWindowOwner $Edit.handle $Edit.processId
    if (-not [OrcaDesktopWin32]::ReplaceEditSelection($Edit.handle, $insert)) {
        throw "window_not_responding: the text field did not answer the insertion in time; the text may still land, so run get-app-state before retrying"
    }
    $action = [pscustomobject]@{ path = "accessibility"; actionName = "EM_REPLACESEL"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "readback_unsupported" } }
    $after = if ($null -eq $before) { $null } else { [OrcaDesktopWin32]::GetEditText($Edit.handle, $EditReadbackLimit) }
    # Why: a text past the read limit can't show the whole result, so it neither proves nor disproves the insertion.
    if ($null -eq $after -or $before.Length -ge $EditReadbackLimit -or $after.Length -ge $EditReadbackLimit) { return $action }
    # Why: RichEdit counts a line break as one character in its selection but may read it back as CRLF.
    $current = if ($Edit.rich) { ConvertTo-OrcaEditNewlines $before $true } else { $before }
    $actual = if ($Edit.rich) { ConvertTo-OrcaEditNewlines $after $true } else { $after }
    $expected = $null
    if ($null -ne $selection -and [Math]::Max($selection[0], $selection[1]) -le $current.Length) {
        $start = [Math]::Min($selection[0], $selection[1])
        $end = [Math]::Max($selection[0], $selection[1])
        $expected = $current.Substring(0, $start) + (ConvertTo-OrcaEditNewlines $Text $Edit.rich) + $current.Substring($end)
    }
    if ($null -ne $expected -and $actual -ceq $expected) {
        $action.verification = [pscustomobject]@{ state = "verified"; property = "elementText" }
    } elseif ($after -ceq $before) {
        throw "text_insertion_unconfirmed: element $Index did not change after the insertion; run get-app-state to check the field before retrying"
    } elseif ($null -ne $expected) {
        $action.verification = [pscustomobject]@{ state = "unverified"; reason = "text_mismatch" }
    }
    $action
}

function Set-OrcaTextCaret($Element, [string]$Leading) {
    # Why: a ValuePattern write resets WPF's caret to the start, so the next insertion would land there.
    try {
        # Why: UIA moves by caret positions, which keep a surrogate pair, a combining sequence and a CRLF together.
        $positions = (New-Object Globalization.StringInfo $Leading).LengthInTextElements - ([regex]::Matches($Leading, "`r`n")).Count
        $start = [Windows.Automation.Text.TextPatternRangeEndpoint]::Start
        $end = [Windows.Automation.Text.TextPatternRangeEndpoint]::End
        $leadingRange = $Element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.Clone()
        $leadingRange.MoveEndpointByRange($end, $leadingRange, $start)
        [void]$leadingRange.MoveEndpointByUnit($end, [Windows.Automation.Text.TextUnit]::Character, $positions)
        # Why: a provider that counts positions differently would put the caret elsewhere, so only a confirmed prefix moves it.
        if ($leadingRange.GetText(-1) -cne $Leading) { return }
        $leadingRange.MoveEndpointByRange($start, $leadingRange, $end)
        $leadingRange.Select()
    } catch {}
}

function Get-OrcaTextSelectionOffsets($Element) {
    try {
        $text = $Element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
        $ranges = @($text.GetSelection())
        if ($ranges.Count -ne 1) { return $null }
        $leading = $text.DocumentRange.Clone()
        $leading.MoveEndpointByRange([Windows.Automation.Text.TextPatternRangeEndpoint]::End, $ranges[0], [Windows.Automation.Text.TextPatternRangeEndpoint]::Start)
        $start = $leading.GetText(-1).Length
        @($start, ($start + $ranges[0].GetText(-1).Length))
    } catch {
        $null
    }
}

function Invoke-OrcaValueTextInsertion($Element, [int]$Index, [string]$Text) {
    $pattern = try { $Element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern) } catch { $null }
    if ($null -eq $pattern) { return $null }
    if ($pattern.Current.IsReadOnly) { throw "element $Index text is not settable: the field is read-only" }
    # Why: Chromium applies a value write as replaced inner text, which editors with their own model miss or revert.
    if ((Get-OrcaProperty $Element "FrameworkId") -eq "Chrome") { return $null }
    if (Test-OrcaSensitiveElement $Element) {
        throw "element $Index text is not settable at its caret: it is a password field, whose text can't be read; use set-value to replace it"
    }
    $current = [string]$pattern.Current.Value
    $selection = Get-OrcaTextSelectionOffsets $Element
    # Why: without a readable selection the caret is unknown; appending matches macOS's default insertion point.
    if ($null -eq $selection -or $selection[1] -gt $current.Length) { $selection = @($current.Length, $current.Length) }
    $next = $current.Substring(0, $selection[0]) + $Text + $current.Substring($selection[1])
    $pattern.SetValue($next)
    # Why: Chromium applies the write asynchronously, so poll briefly like the range readback.
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        $actual = try { [string]$pattern.Current.Value } catch { $null }
        if ($actual -ceq $next -or $stopwatch.ElapsedMilliseconds -ge 500) { break }
        Start-Sleep -Milliseconds 25
    }
    if ($actual -ceq $next) { Set-OrcaTextCaret $Element ($current.Substring(0, $selection[0]) + $Text) }
    $verification = if ($actual -ceq $next) {
        [pscustomobject]@{ state = "verified"; property = "elementText" }
    } elseif ($null -eq $actual) {
        [pscustomobject]@{ state = "unverified"; reason = "readback_unsupported" }
    } elseif ($actual -ceq $current) {
        [pscustomobject]@{ state = "unverified"; reason = "accessibility_action_unasserted" }
    } else {
        [pscustomobject]@{ state = "unverified"; reason = "text_mismatch" }
    }
    [pscustomobject]@{ path = "accessibility"; actionName = "setValue"; fallbackReason = $null; verification = $verification }
}

function Test-OrcaTextPatternReadOnly($Element) {
    try {
        $range = $Element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange
        $range.GetAttributeValue([Windows.Automation.TextPattern]::IsReadOnlyAttribute) -eq $true
    } catch {
        $false
    }
}

function Invoke-OrcaElementTextInsertion($Element, $Record, $Process, [IntPtr]$WindowHandle, $RootElement, $Operation, [string]$Text) {
    if ($null -eq $Element) {
        throw "stale element: element $($Record.index) is gone; run get-app-state again and use a fresh element index"
    }
    $index = [int]$Record.index
    # Why: edit messages bypass a disabled field's lock, which set-value's UI Automation write honours.
    if (Test-OrcaElementDisabled $Element) { throw "element $index text is not settable: the field is disabled" }
    $edit = Get-OrcaNativeEdit $Element $Process
    if ($null -ne $edit) { return Invoke-OrcaEditTextInsertion $edit $index $Text }
    # Why: list and tree items also take ValuePattern, where a write renames them rather than typing.
    $controlType = try { [string]$Element.Current.ControlType.ProgrammaticName } catch { "" }
    if ($controlType -notin @("ControlType.Edit", "ControlType.Document")) {
        throw "element $index text is not settable: it is not a text field"
    }
    $action = Invoke-OrcaValueTextInsertion $Element $index $Text
    if ($null -ne $action) { return $action }
    # Why: a read-only document with no ValuePattern (WPF RichTextBox) says so only through TextPattern; keys would do nothing.
    if (Test-OrcaTextPatternReadOnly $Element) { throw "element $index text is not settable: the field is read-only" }
    if (-not [bool]$Operation.restoreWindow) {
        throw (New-OrcaForegroundRefusal $Process "element $index accepts text only as keys, which go only to the window in front" "" "takes the user's keyboard")
    }
    $failure = Restore-OrcaWindow $WindowHandle $RootElement
    Assert-OrcaKeyboardFocus $WindowHandle $Operation $failure $Process
    try { $Element.SetFocus() } catch {
        throw "window_not_focused: element $index did not take keyboard focus; no text was sent"
    }
    Send-OrcaText $WindowHandle $Text
    [pscustomobject]@{ path = "synthetic"; actionName = "typeText"; fallbackReason = "actionUnsupported"; verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_input" } }
}

function Get-OrcaRangeValueText($Element) {
    try {
        $pattern = $Element.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
        ([double]$pattern.Current.Value).ToString([Globalization.CultureInfo]::InvariantCulture)
    } catch {
        ""
    }
}

function Test-OrcaRangeValueWritable($Element) {
    try {
        -not $Element.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern).Current.IsReadOnly
    } catch {
        $false
    }
}

function Get-OrcaExpandCollapseActions($Element) {
    try {
        $state = $Element.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState
    } catch {
        return @()
    }
    switch ($state) {
        ([Windows.Automation.ExpandCollapseState]::Collapsed) { return @("Expand") }
        ([Windows.Automation.ExpandCollapseState]::Expanded) { return @("Collapse") }
        ([Windows.Automation.ExpandCollapseState]::PartiallyExpanded) { return @("Expand", "Collapse") }
    }
    @()
}

function Test-OrcaElementDisabled($Element) {
    try { return -not [bool]$Element.Current.IsEnabled } catch { return $false }
}

function Render-OrcaTree($RootElement, $WindowFrame, [bool]$CompactBrowserTabs = $false, [int]$MaxNodesLimit = 0, [int]$MaxDepthLimit = 0) {
    $frameX = if ($null -ne $WindowFrame) { [double]$WindowFrame.x } else { 0.0 }
    $frameY = if ($null -ne $WindowFrame) { [double]$WindowFrame.y } else { 0.0 }
    $nodeLimit = if ($MaxNodesLimit -gt 0) { $MaxNodesLimit } else { $MaxNodes }
    $depthLimit = if ($MaxDepthLimit -gt 0) { $MaxDepthLimit } else { $MaxDepth }
    $captured = [OrcaDesktopWin32]::CaptureTree($RootElement, $frameX, $frameY, $nodeLimit, $depthLimit, $TextLimit, [bool]$CompactBrowserTabs)
    [pscustomobject]@{
        elements = @($captured.elements)
        lines = @($captured.lines)
        truncation = $captured.truncation
    }
}

function ConvertTo-OrcaImageBytes([System.Drawing.Image]$Image, [string]$Format) {
    $stream = $null
    $parameters = $null
    try {
        $stream = New-Object System.IO.MemoryStream
        if ($Format -eq "jpeg") {
            $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
                Where-Object { $_.FormatID -eq [System.Drawing.Imaging.ImageFormat]::Jpeg.Guid } |
                Select-Object -First 1
            $parameters = New-Object System.Drawing.Imaging.EncoderParameters 1
            $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$JpegScreenshotQuality)
            $Image.Save($stream, $codec, $parameters)
        } else {
            $Image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        }
        return ,$stream.ToArray()
    } finally {
        if ($null -ne $parameters) { $parameters.Dispose() }
        if ($null -ne $stream) { $stream.Dispose() }
    }
}

# The size and format the caller asked for; a value the RPC layer would refuse is ignored.
function Get-OrcaScreenshotRequest($Operation) {
    $request = [pscustomobject]@{ format = "png"; maxScale = $null; maxEdge = $null }
    if ($Operation.screenshotFormat -eq "jpeg") { $request.format = "jpeg" }
    foreach ($pair in @(@("screenshotScale", "maxScale"), @("screenshotMaxEdge", "maxEdge"))) {
        $value = $Operation.($pair[0])
        if (($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal]) -and [double]$value -gt 0 -and -not [double]::IsInfinity([double]$value)) {
            $request.($pair[1]) = [double]$value
        }
    }
    $request
}

function New-OrcaScreenshotPayload([byte[]]$Bytes, [string]$Format, [int]$Width, [int]$Height, [double]$Scale) {
    [pscustomobject]@{
        base64 = [Convert]::ToBase64String($Bytes)
        format = $Format
        width = $Width
        height = $Height
        scale = $Scale
    }
}

function Resize-OrcaBitmap([System.Drawing.Bitmap]$Source, [int]$Width, [int]$Height) {
    $resized = $null
    $graphics = $null
    try {
        $resized = New-Object System.Drawing.Bitmap $Width, $Height
        $graphics = [System.Drawing.Graphics]::FromImage($resized)
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
        $graphics.DrawImage($Source, 0, 0, $Width, $Height)
        $result = $resized
        $resized = $null
        return $result
    } finally {
        if ($null -ne $graphics) { $graphics.Dispose() }
        if ($null -ne $resized) { $resized.Dispose() }
    }
}

function Get-OrcaBoundedScreenshotPayload([System.Drawing.Bitmap]$Bitmap, $Request) {
    $originalWidth = [int][Math]::Max(1, $Bitmap.Width)
    $originalHeight = [int][Math]::Max(1, $Bitmap.Height)
    $longEdge = [double][Math]::Max($originalWidth, $originalHeight)
    # Captures here are one pixel per window coordinate, so the scale cap is the resize factor itself.
    $requested = 1.0
    if ($null -ne $Request.maxScale) { $requested = [Math]::Min($requested, $Request.maxScale) }
    if ($null -ne $Request.maxEdge) { $requested = [Math]::Min($requested, $Request.maxEdge / $longEdge) }

    # Why: screenshots cross process boundaries as base64 in JSON; after the requested size, cap noisy
    # large-window payloads to match the macOS provider's memory bounds.
    $scales = New-Object System.Collections.Generic.List[double]
    $scales.Add($requested)
    $scale = [Math]::Min($requested, $MaxScreenshotEdge / $longEdge)
    while ($scale -ge $MinScreenshotScale) {
        $scales.Add($scale)
        $scale *= $ScreenshotScaleStep
    }

    $tried = $null
    foreach ($candidateScale in $scales) {
        # Rounds down, so a requested scale or edge is a ceiling; the epsilon keeps an exact product such as 0.5 x 200 whole.
        $width = [int][Math]::Max(1, [Math]::Floor($originalWidth * $candidateScale + 1e-9))
        $height = [int][Math]::Max(1, [Math]::Floor($originalHeight * $candidateScale + 1e-9))
        if ("${width}x${height}" -eq $tried) { continue }
        $tried = "${width}x${height}"

        $resized = $null
        try {
            $image = $Bitmap
            if ($width -ne $originalWidth -or $height -ne $originalHeight) {
                $resized = Resize-OrcaBitmap $Bitmap $width $height
                $image = $resized
            }
            $candidateBytes = ConvertTo-OrcaImageBytes $image $Request.format
            if ($candidateBytes.Length -le $MaxScreenshotPngBytes) {
                return New-OrcaScreenshotPayload $candidateBytes $Request.format $width $height ($width / [double]$originalWidth)
            }
        } finally {
            if ($null -ne $resized) { $resized.Dispose() }
        }
    }

    [pscustomobject]@{
        error = [pscustomobject]@{
            code = "screenshot_failed"
            message = "screenshot exceeded the computer-use payload cap after downscaling; retry with --no-screenshot or target a smaller window"
        }
    }
}

function Get-OrcaScreenshot($ScreenshotRequest, $WindowFrame, [IntPtr]$WindowHandle) {
    if ($null -eq $ScreenshotRequest -or $null -eq $WindowFrame) { return $null }
    $bitmap = $null
    $graphics = $null
    try {
        $width = [int][Math]::Max(1, [Math]::Round($WindowFrame.width))
        $height = [int][Math]::Max(1, [Math]::Round($WindowFrame.height))
        $bitmap = [OrcaDesktopWin32]::CaptureWindow($WindowHandle, $width, $height, $WindowResponseTimeoutMilliseconds)
        if ($null -eq $bitmap) {
            # Screen copy shows whatever is on top, so it is only the fallback for windows that render blank.
            $bitmap = New-Object System.Drawing.Bitmap $width, $height
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            $graphics.CopyFromScreen([int][Math]::Round($WindowFrame.x), [int][Math]::Round($WindowFrame.y), 0, 0, $bitmap.Size)
        }
        Get-OrcaBoundedScreenshotPayload $bitmap $ScreenshotRequest
    } catch {
        $null
    } finally {
        if ($null -ne $graphics) { $graphics.Dispose() }
        if ($null -ne $bitmap) { $bitmap.Dispose() }
    }
}

function New-OrcaSnapshot([string]$Query, $ScreenshotRequest, $WindowId = $null, $WindowIndex = $null, [bool]$RestoreWindow = $false, $TreeRoot = $null, $AllowedMonitors = $null, [int]$MaxNodesLimit = 0, [int]$MaxDepthLimit = 0) {
    $process = Find-OrcaProcess $Query
    $handle = Resolve-OrcaTargetWindow $process $WindowId $WindowIndex $AllowedMonitors
    # Root first: its hang probe must run before ShowWindow, which blocks on a hung window.
    $root = Get-OrcaRootElement $process $handle
    # Why: observation works behind other windows, so a refused raise still returns the snapshot.
    if ($RestoreWindow) { [void](Restore-OrcaWindow $handle $root) }
    $windowFrame = Get-OrcaWindowFrame $handle $root
    $walkRoot = $root
    if ($null -ne $TreeRoot) {
        $walkRoot = Find-OrcaElement $root $TreeRoot
        if ($null -eq $walkRoot) {
            throw "stale element: element $($TreeRoot.index) is gone; run get-app-state again and use a fresh element index"
        }
    }
    $tree = Render-OrcaTree $walkRoot $windowFrame (Test-OrcaBrowserProcess $process) $MaxNodesLimit $MaxDepthLimit
    $windowTitle = [OrcaDesktopWin32]::GetWindowTitle($handle)
    $screen = Get-OrcaWindowScreenInfo $handle
    # 密码页的截图会直接暴露已保存的凭据；树仍可读，其中敏感字段的值已脱敏。
    $sensitiveReason = Get-OrcaSensitiveTargetReason $process $root $windowTitle
    $screenshot = if ($null -ne $sensitiveReason) {
        [pscustomobject]@{
            error = [pscustomobject]@{
                code = "sensitive_target"
                message = "screenshot blocked: $sensitiveReason. Input is refused by design; observe the tree only, or ask the user to act."
            }
        }
    } else {
        Get-OrcaScreenshot $ScreenshotRequest $windowFrame $handle
    }

    [pscustomobject]@{
        snapshotId = [guid]::NewGuid().ToString()
        app = New-OrcaAppRecord $process $windowTitle
        windowTitle = $windowTitle
        windowId = [int64]$handle
        windowBounds = $windowFrame
        isMinimized = [OrcaDesktopWin32]::IsIconic($handle)
        isOffscreen = [OrcaDesktopWin32]::IsWindowCloaked($handle)
        screenIndex = $screen.screenIndex
        monitorId = $screen.monitorId
        dpi = $screen.dpi
        scale = $screen.scale
        monitorBounds = $screen.monitorBounds
        workArea = $screen.workArea
        sensitive = ($null -ne $sensitiveReason)
        sensitivityReason = $sensitiveReason
        screenshotBase64 = if ($null -ne $screenshot) { $screenshot.base64 } else { $null }
        screenshotFormat = if ($null -ne $screenshot) { $screenshot.format } else { $null }
        screenshotWidth = if ($null -ne $screenshot) { $screenshot.width } else { $null }
        screenshotHeight = if ($null -ne $screenshot) { $screenshot.height } else { $null }
        screenshotScale = if ($null -ne $screenshot) { $screenshot.scale } else { $null }
        screenshotError = if ($null -ne $screenshot) { $screenshot.error } else { $null }
        coordinateSpace = "window"
        truncation = $tree.truncation
        treeLines = @($tree.lines)
        focusedSummary = $null
        focusedElementId = $null
        selectedText = $null
        elements = @($tree.elements)
    }
}

function Get-OrcaAppList($AllowedMonitors = $null) {
    # 显示器范围也作用在“列应用”上：看不到范围外的应用，Agent 就不会以为可以操作它。
    @(Get-OrcaWindowProcesses | Where-Object {
        if (@(Get-OrcaAllowedMonitorIds $AllowedMonitors).Count -eq 0) { return $true }
        foreach ($handle in @(Get-OrcaProcessTargetWindows $_)) {
            if (Test-OrcaMonitorAllowed $handle $AllowedMonitors) { return $true }
        }
        return $false
    } | ForEach-Object {
        New-OrcaAppRecord $_
    })
}

function Get-OrcaWindowList([string]$Query, $AllowedMonitors = $null) {
    $process = Find-OrcaProcess $Query
    # 一个应用对应一个主操作窗口（与 Orca 一致）；显示器范围在解析时校验，范围外直接拒绝。
    $handle = Resolve-OrcaTargetWindow $process $null $null $AllowedMonitors
    $root = Get-OrcaRootElement $process $handle
    $windowFrame = Get-OrcaWindowFrame $handle $root
    $x = $null
    $y = $null
    $width = 0
    $height = 0
    if ($null -ne $windowFrame) {
        $x = [int][Math]::Round($windowFrame.x)
        $y = [int][Math]::Round($windowFrame.y)
        $width = [int][Math]::Max(0, [Math]::Round($windowFrame.width))
        $height = [int][Math]::Max(0, [Math]::Round($windowFrame.height))
    }
    $windowTitle = [OrcaDesktopWin32]::GetWindowTitle($handle)
    $app = New-OrcaAppRecord $process $windowTitle
    $screen = Get-OrcaWindowScreenInfo $handle
    [pscustomobject]@{
        app = $app
        monitors = @(Get-OrcaMonitors)
        windows = @([pscustomobject]@{
            index = 0
            app = $app
            id = [int64]$handle
            title = $windowTitle
            x = $x
            y = $y
            width = $width
            height = $height
            isMinimized = [OrcaDesktopWin32]::IsIconic($handle)
            isOffscreen = [OrcaDesktopWin32]::IsWindowCloaked($handle)
            screenIndex = $screen.screenIndex
            monitorId = $screen.monitorId
            dpi = $screen.dpi
            scale = $screen.scale
            monitorBounds = $screen.monitorBounds
            workArea = $screen.workArea
            platform = [pscustomobject]@{ backend = "uia"; nativeWindowHandle = [int64]$handle }
        })
    }
}

function Resolve-OrcaLaunchExecutable([string]$Query) {
    $needle = $Query.Trim()
    if ([System.IO.Path]::IsPathRooted($needle)) {
        if (Test-Path -LiteralPath $needle -PathType Leaf) { return $needle }
        throw "appNotFound(`"$Query`")"
    }
    $exe = if ($needle.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)) { $needle } else { "$needle.exe" }
    $command = Get-Command -Name ([WildcardPattern]::Escape($exe)) -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $command) { return [string]$command.Source }
    # Why: Start-Process finds apps such as chrome.exe through App Paths, which PATH lookup misses.
    foreach ($hive in @("HKCU:", "HKLM:")) {
        $entry = Get-ItemProperty -LiteralPath "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe" -ErrorAction SilentlyContinue
        if ($null -eq $entry -or [string]::IsNullOrWhiteSpace([string]$entry.'(default)')) { continue }
        $path = [Environment]::ExpandEnvironmentVariables(([string]$entry.'(default)').Trim('"'))
        if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
    }
    throw "appNotFound(`"$Query`")"
}

function Wait-OrcaLaunchedWindow([int]$ProcessId, [string]$ProcessName, [DateTime]$StartedAt, [int]$TimeoutMilliseconds, $BeforeFrameWindows = $null, [IntPtr]$ForegroundBefore = [IntPtr]::Zero) {
    if ($null -eq $BeforeFrameWindows) { $BeforeFrameWindows = Get-OrcaApplicationFrameWindowSet }
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
        if ($null -ne $process -and $process.MainWindowHandle -ne 0) {
            return New-OrcaLaunchTarget $process ([IntPtr]$process.MainWindowHandle) $true
        }
        # 业务原因：UWP/AppX 的可见窗口挂在 ApplicationFrameHost 下，而启动的进程
        # （calc.exe）本身没有顶层窗口，且可能已经退出（存根 → 真实应用）。
        $frame = Find-OrcaNewApplicationFrameWindow $BeforeFrameWindows
        if ($null -ne $frame) { return $frame }
        if ($null -eq $process) {
            # 业务原因：Windows 11 的 notepad.exe 等存根会以同名启动真实应用后退出。
            $handoff = Get-OrcaWindowProcesses | Where-Object {
                $_.ProcessName -ieq $ProcessName -and $_.StartTime -ge $StartedAt
            } | Select-Object -First 1
            if ($null -ne $handoff) { return New-OrcaLaunchTarget $handoff ([IntPtr]$handoff.MainWindowHandle) $true }
            # 业务原因：单实例 UWP 应用再次启动时只会抬起已有外框窗口，不一定新建窗口；
            # 若启动前已存在的外框窗口刚被切到前台，就把它视为"已在运行"。
            $foreground = [OrcaDesktopWin32]::GetForegroundWindow()
            if ($foreground -ne [IntPtr]::Zero -and $foreground -ne $ForegroundBefore -and
                $BeforeFrameWindows.Contains($foreground.ToInt64()) -and
                [OrcaDesktopWin32]::IsApplicationFrameWindow($foreground) -and
                -not [string]::IsNullOrWhiteSpace([OrcaDesktopWin32]::GetWindowTitle($foreground))) {
                $owner = [uint32]0
                [void][OrcaDesktopWin32]::GetWindowThreadProcessId($foreground, [ref]$owner)
                $ownerProcess = Get-Process -Id ([int]$owner) -ErrorAction SilentlyContinue
                if ($null -ne $ownerProcess -and $ownerProcess.ProcessName -eq "ApplicationFrameHost") {
                    return New-OrcaLaunchTarget $ownerProcess $foreground $false
                }
            }
        }
        Start-Sleep -Milliseconds 100
    }
    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($null -ne $process) { return New-OrcaLaunchTarget $process ([IntPtr]$process.MainWindowHandle) $true }
    $null
}

function New-OrcaLaunchResult($Process, [bool]$Launched, [IntPtr]$WindowHandle = [IntPtr]::Zero) {
    $owner = [uint32]0
    [void][OrcaDesktopWin32]::GetWindowThreadProcessId([OrcaDesktopWin32]::GetForegroundWindow(), [ref]$owner)
    # Why: measured, not taken from the request; an app may raise itself however it was started.
    $delivery = if ($owner -eq $Process.Id) { "foreground" } else { "background" }
    $windowTitle = if ($WindowHandle -ne [IntPtr]::Zero) { [OrcaDesktopWin32]::GetWindowTitle($WindowHandle) } else { "" }
    [pscustomobject]@{ ok = $true; app = New-OrcaAppRecord $Process $windowTitle; launched = $Launched; delivery = $delivery }
}

function Find-OrcaRunningLaunchTarget([string]$ProcessName, [string]$ExecutablePath = "") {
    # Why: starting a running app again usually opens a second window over the user's work; tray-only apps count too.
    $remembered = Get-OrcaRememberedLaunch $ProcessName $ExecutablePath
    if ($null -ne $remembered) {
        Assert-OrcaProcessAllowed $remembered.Process ([OrcaDesktopWin32]::GetWindowTitle($remembered.WindowHandle))
        return $remembered
    }
    $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    $running = @(Get-Process -Name ([WildcardPattern]::Escape($ProcessName)) -ErrorAction SilentlyContinue | Where-Object {
        # A resolved executable must be that file, not another copy with the same name.
        $_.SessionId -eq $session -and ([string]::IsNullOrEmpty($ExecutablePath) -or [string]$_.Path -ieq $ExecutablePath)
    }) | Sort-Object { $_.MainWindowHandle -eq 0 } | Select-Object -First 1
    if ($null -ne $running) {
        Assert-OrcaProcessAllowed $running
        return New-OrcaLaunchTarget $running ([IntPtr]$running.MainWindowHandle) $false
    }
    $null
}

# 启动结果附带启动前后的前台/鼠标证据；调用方可用它证明 SW_SHOWNOACTIVATE 没有抢前台。
function Add-OrcaLaunchEvidence($Result, [IntPtr]$ForegroundBefore, $CursorBefore) {
    $Result | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
        New-OrcaInputEvidence $ForegroundBefore $CursorBefore (Get-OrcaCursorPosition)
    )
    $Result
}

function Invoke-OrcaLaunchApp($Operation) {
    $query = ([string]$Operation.app).Trim()
    if ([string]::IsNullOrWhiteSpace($query)) { throw 'appNotFound("")' }
    $foregroundBefore = [OrcaDesktopWin32]::GetForegroundWindow()
    $cursorBeforeLaunch = Get-OrcaCursorPosition
    # A bare name means any running copy; a path means that file, checked once it resolves.
    if (-not [System.IO.Path]::IsPathRooted($query)) {
        $queryName = if ($query.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)) { $query.Substring(0, $query.Length - 4) } else { $query }
        $running = Find-OrcaRunningLaunchTarget $queryName
        if ($null -ne $running) {
            return Add-OrcaLaunchEvidence (New-OrcaLaunchResult $running.Process $false $running.WindowHandle) $foregroundBefore $cursorBeforeLaunch
        }
    }

    $executable = [System.IO.Path]::GetFullPath((Resolve-OrcaLaunchExecutable $query))
    # Why: an App Paths alias can name a differently named executable.
    $running = Find-OrcaRunningLaunchTarget ([System.IO.Path]::GetFileNameWithoutExtension($executable)) $executable
    if ($null -ne $running) {
        return Add-OrcaLaunchEvidence (New-OrcaLaunchResult $running.Process $false $running.WindowHandle) $foregroundBefore $cursorBeforeLaunch
    }
    $name = [System.IO.Path]::GetFileNameWithoutExtension($executable).ToLowerInvariant().Replace(" ", "")
    foreach ($fragment in $BlockedAppFragments) {
        if ($name.Contains($fragment.Replace(" ", ""))) { throw "appBlocked(`"$name`")" }
    }
    $activate = [bool]$Operation.activate
    # Why: the host runs this script with ELECTRON_RUN_AS_NODE=1, which would start an Electron app as bare Node.
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $startedAt = (Get-Date).AddSeconds(-1)
    # 启动前记录窗口集合，之后新出现的 ApplicationFrameWindow 才可能属于本次启动的 UWP 应用。
    $beforeFrames = Get-OrcaApplicationFrameWindowSet
    try {
        $processId = if ($activate) {
            (Start-Process -FilePath $executable -PassThru).Id
        } else {
            [OrcaDesktopWin32]::LaunchWithoutForeground($executable, [System.IO.Path]::GetDirectoryName($executable))
        }
    } catch {
        throw "app_launch_failed: could not launch '$query': $($_.Exception.Message)"
    }
    $launchName = [System.IO.Path]::GetFileNameWithoutExtension($executable)
    $target = Wait-OrcaLaunchedWindow $processId $launchName $startedAt 10000 $beforeFrames $foregroundBefore
    if ($null -eq $target) {
        throw "app_launch_failed: the process started for '$query' exited; if it handed off to another process, find that one with list-apps"
    }
    $process = $target.Process
    if ($target.WindowHandle -ne [IntPtr]::Zero) {
        Set-OrcaTargetWindowHint ([int]$process.Id) $target.WindowHandle
        Set-OrcaRememberedLaunch $launchName $target $executable
    }
    $result = Add-OrcaLaunchEvidence (New-OrcaLaunchResult $process $target.Launched $target.WindowHandle) $foregroundBefore $cursorBeforeLaunch
    # 业务原因：应用到前台时键盘会落在它那里，压到后面会掩盖输入去向（沿用原规则）；
    # 只压本次启动创建的窗口，已在运行的应用窗口不属于本次操作，不能移动。
    $burialHandle = if ($target.WindowHandle -ne [IntPtr]::Zero) { $target.WindowHandle } elseif ($process.MainWindowHandle -ne 0) { [IntPtr]$process.MainWindowHandle } else { [IntPtr]::Zero }
    if ($target.Launched -and -not $activate -and $result.delivery -eq "background" -and $burialHandle -ne [IntPtr]::Zero) {
        [void][OrcaDesktopWin32]::SendWindowToBack($burialHandle)
    }
    $result
}

function Get-OrcaHandshake {
    [pscustomobject]@{
        platform = "win32"
        provider = "assay-computer-use-windows"
        providerVersion = "1.0.0"
        protocolVersion = 1
        # 诊断用：坐标一致性依赖的 DPI 上下文（per_monitor_v2 最佳）。
        dpiAwareness = $script:OrcaDpiAwareness
        # 设置页据此展示显示器与允许范围；index 只是本次枚举顺序，持久化用 id。
        monitors = @(Get-OrcaMonitors)
        supports = [pscustomobject]@{
            apps = [pscustomobject]@{ list = $true; bundleIds = $false; pids = $true; launch = $true }
            windows = [pscustomobject]@{ list = $true; targetById = $true; targetByIndex = $true; focus = $false; moveResize = $false }
            observation = [pscustomobject]@{ screenshot = $true; annotatedScreenshot = $false; elementFrames = $true; ocr = $false; disabledState = $true }
            actions = [pscustomobject]@{
                click = $true
                typeText = $true
                typeTextElement = $true
                pressKey = $true
                hotkey = $true
                pasteText = $true
                scroll = $true
                drag = $true
                setValue = $true
                performAction = $true
            }
            surfaces = [pscustomobject]@{ menus = $false; dialogs = $false; dock = $false; menubar = $false }
            # 默认 background：UIA 与 WM_* 消息都不激活窗口；显式 restoreWindow 才走真实输入。
            input = [pscustomobject]@{ background = $true }
        }
    }
}

function Test-OrcaSameRuntimeId($Left, $Right) {
    if ($null -eq $Left -or $null -eq $Right -or $Left.Count -ne $Right.Count) { return $false }
    for ($i = 0; $i -lt $Left.Count; $i++) {
        if ([int]$Left[$i] -ne [int]$Right[$i]) { return $false }
    }
    $true
}

function Find-OrcaElement($RootElement, $Record) {
    if ($null -eq $Record) { return $null }
    if ([int]$Record.index -eq 0) { return $RootElement }
    try {
        return [OrcaDesktopWin32]::FindOrcaElementByRuntimeId($RootElement, [int[]]@($Record.runtimeId))
    } catch {
        return $null
    }
}

# Why: UI Automation's Invoke and Toggle focus a WinForms button first, which activates its background window;
# BM_CLICK runs the button's own click (and check box or radio state) with no focus change.
function Invoke-OrcaNativeButtonClick($Element, $Process) {
    if ($null -eq $Process) { return $false }
    # Why: measured on WinForms, whose buttons click on BM_CLICK directly; a user32 button simulates the mouse and
    # sets focus, which can fail in an inactive dialog, so those keep the UI Automation pattern.
    if ((Get-OrcaProperty $Element "ClassName") -notmatch "^WindowsForms\d+\.BUTTON\.") { return $false }
    $button = Get-OrcaNativeControl $Element $Process "Button"
    if ($null -eq $button) { return $false }
    # Why: a group box shares the Button class but presses nothing; real buttons offer one of these patterns.
    $patterns = @(try { $Element.GetSupportedPatterns() } catch { @() })
    $pressable = @([Windows.Automation.InvokePattern]::Pattern, [Windows.Automation.TogglePattern]::Pattern, [Windows.Automation.SelectionItemPattern]::Pattern)
    if (@($patterns | Where-Object { $pressable -contains $_ }).Count -eq 0) { return $false }
    # A click that opens a modal dialog doesn't return until the dialog closes, so an unanswered BM_CLICK still counts as sent.
    [void][OrcaDesktopWin32]::SendControlMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
    $true
}

# False only when the element offers none of these patterns; a pattern that fails is an error, never a cue for a real click.
function Invoke-OrcaPrimaryAction($Element, $Index, $Process) {
    if (Invoke-OrcaNativeButtonClick $Element $Process) { return $true }
    foreach ($pattern in @(
        [Windows.Automation.InvokePattern]::Pattern,
        [Windows.Automation.SelectionItemPattern]::Pattern,
        [Windows.Automation.TogglePattern]::Pattern
    )) {
        $instance = $null
        if (-not $Element.TryGetCurrentPattern($pattern, [ref]$instance)) { continue }
        $name = ([string]$pattern.ProgrammaticName) -replace "PatternIdentifiers\.Pattern$", ""
        try {
            if ($pattern -eq [Windows.Automation.InvokePattern]::Pattern) { $instance.Invoke() }
            elseif ($pattern -eq [Windows.Automation.SelectionItemPattern]::Pattern) { $instance.Select() }
            else { $instance.Toggle() }
            return $true
        } catch {
            # Why: PowerShell wraps exceptions from method calls, so match the provider's own exception.
            $failure = $_.Exception.GetBaseException()
            if ($failure -is [Windows.Automation.ElementNotEnabledException]) {
                throw "element_not_enabled: element $Index is disabled, so no input was sent; do what enables it first, then run get-app-state and retry once its line no longer lists disabled"
            }
            throw "UI Automation $name failed on element ${Index}: $($failure.Message); no mouse click was sent in its place. Run get-app-state to check whether it took effect before retrying"
        }
    }
    $false
}

function Invoke-OrcaNamedAction($Element, [string]$Action) {
    $wanted = ""
    # Why: accept the rendered name ("ScrollToVisible") and macOS's spaced form ("scroll to visible").
    if ($null -ne $Action) { $wanted = ($Action -replace "\s+", "").ToLowerInvariant() }
    switch ($wanted) {
        "invoke" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
            $pattern.Invoke()
            return $true
        }
        "select" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
            $pattern.Select()
            return $true
        }
        "toggle" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
            $pattern.Toggle()
            return $true
        }
        "expand" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
            $pattern.Expand()
            return $true
        }
        "collapse" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
            $pattern.Collapse()
            return $true
        }
        "scrolltovisible" {
            $pattern = $Element.GetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern)
            $pattern.ScrollIntoView()
            return $true
        }
        default {
            return $false
        }
    }
}

function Test-OrcaRangeValueMatches([string]$Actual, [double]$Expected) {
    # Why: allow float32 rounding (0.1 reads back 0.100000001), but cap it so a snapped neighbour never verifies at any size.
    $actualNumber = 0.0
    [double]::TryParse($Actual, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$actualNumber) -and
        [Math]::Abs($actualNumber - $Expected) -le [Math]::Min(1e-6 * [Math]::Max(1.0, [Math]::Abs($Expected)), 1e-3)
}

function Set-OrcaNativeComboValue($Element, $Process, [string]$Value) {
    $combo = Get-OrcaNativeControl $Element $Process "ComboBox"
    if ($null -eq $combo) { return $null }
    # Why: an owner-drawn combo without CBS_HASSTRINGS keeps item data, not names, so its items can't be found by name.
    $style = [OrcaDesktopWin32]::GetWindowLong($combo, -16)
    if (($style -band 0x0030) -ne 0 -and ($style -band 0x0200) -eq 0) { return $null }
    $count = [OrcaDesktopWin32]::SendControlMessage($combo, 0x0146, [IntPtr]::Zero, [IntPtr]::Zero)
    if ($null -eq $count -or $count -le 0) { return $null }
    # Why: CB_FINDSTRINGEXACT ignores case and wraps, so walk its hits once and keep those whose text matches exactly.
    $exact = @()
    $first = [OrcaDesktopWin32]::FindControlString($combo, 0x0158, -1, $Value)
    $hit = $first
    for ($step = 0; $null -ne $hit -and $hit -ge 0 -and $step -lt $count; $step++) {
        $text = [OrcaDesktopWin32]::GetControlItemText($combo, 0x0149, 0x0148, [int]$hit)
        if ($text -ceq $Value) { $exact += [int]$hit }
        $hit = [OrcaDesktopWin32]::FindControlString($combo, 0x0158, [int]$hit, $Value)
        # Why: a search or read the combo didn't answer could hide a second option with the same name.
        if ($null -eq $text -or $null -eq $hit) {
            throw "window_not_responding: the combo box did not answer its option search in time; nothing was selected"
        }
        if ($hit -eq $first) { break }
    }
    if ($exact.Count -eq 0) { return $null }
    if ($exact.Count -gt 1) { throw "element value is not settable by name: more than one option is named '$Value'" }
    # CB_SETCURSEL changes the selection without opening the list; CBN_SELCHANGE runs the app's own change handler.
    Assert-OrcaWindowOwner $combo ([int]$Process.Id)
    if ($null -eq [OrcaDesktopWin32]::SendControlMessage($combo, 0x014E, [IntPtr]$exact[0], [IntPtr]::Zero)) {
        throw "window_not_responding: the combo box did not answer in time; the selection may still change, so run get-app-state before retrying"
    }
    $parent = [OrcaDesktopWin32]::GetParent($combo)
    if ($parent -ne [IntPtr]::Zero) {
        Assert-OrcaWindowOwner $parent ([int]$Process.Id)
        $command = [IntPtr]((1 -shl 16) -bor ([OrcaDesktopWin32]::GetDlgCtrlID($combo) -band 0xFFFF))
        [void][OrcaDesktopWin32]::SendControlMessage($parent, 0x0111, $command, $combo)
    }
    # Why: the change handler ran inside the send above, so the selection now is the one the app kept.
    $selected = [OrcaDesktopWin32]::SendControlMessage($combo, 0x0147, [IntPtr]::Zero, [IntPtr]::Zero)
    # Why: a handler that clears the selection leaves CB_ERR (-1), which contradicts the write rather than hiding it.
    $actual = if ($null -eq $selected) { $null } elseif ($selected -lt 0) { "" } else { [OrcaDesktopWin32]::GetControlItemText($combo, 0x0149, 0x0148, [int]$selected) }
    $verification = if ($actual -ceq $Value) {
        [pscustomobject]@{ state = "verified"; property = "value" }
    } elseif ($null -eq $actual) {
        [pscustomobject]@{ state = "unverified"; reason = "readback_unsupported" }
    } else {
        [pscustomobject]@{ state = "unverified"; reason = "value_mismatch"; actualPreview = $actual }
    }
    [pscustomobject]@{ verification = $verification }
}

function Set-OrcaNativeEditValue($Element, $Process, [int]$Index, [string]$Value) {
    $edit = Get-OrcaNativeEdit $Element $Process
    if ($null -eq $edit) { return $null }
    # Why: UI Automation's ValuePattern focuses the field first, which activates its background window; selecting
    # everything and replacing it runs the edit's own change notification, which WM_SETTEXT skips for multiline edits.
    Assert-OrcaWindowOwner $edit.handle $edit.processId
    if ($null -eq [OrcaDesktopWin32]::SendControlMessage($edit.handle, 0x00B1, [IntPtr]::Zero, [IntPtr](-1))) {
        throw "window_not_responding: the text field did not answer in time; nothing was written"
    }
    $action = Invoke-OrcaEditTextInsertion $edit $Index $Value -ReplaceAll
    $verification = if ($action.verification.state -eq "verified") {
        [pscustomobject]@{ state = "verified"; property = "value" }
    } elseif ($action.verification.reason -eq "text_mismatch") {
        [pscustomobject]@{ state = "unverified"; reason = "value_mismatch" }
    } else {
        $action.verification
    }
    [pscustomobject]@{ verification = $verification }
}

function Set-OrcaElementValue($Element, $Process, [int]$Index, [string]$Value) {
    if ($null -ne $Process) {
        # Why: these write native controls without focusing them; a disabled one is locked against the user, so it is refused.
        $native = (Test-OrcaEditClass (Get-OrcaProperty $Element "ClassName")) -or (Test-OrcaNativeClass (Get-OrcaProperty $Element "ClassName") "ComboBox")
        if ($native -and (Test-OrcaElementDisabled $Element)) {
            throw "element_not_enabled: element $Index is disabled, so no input was sent; do what enables it first, then run get-app-state and retry once its line no longer lists disabled"
        }
        $combo = Set-OrcaNativeComboValue $Element $Process $Value
        if ($null -ne $combo) { return $combo }
        $edit = Set-OrcaNativeEditValue $Element $Process $Index $Value
        if ($null -ne $edit) { return $edit }
    }
    try {
        $pattern = $Element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        if (-not $pattern.Current.IsReadOnly) {
            $pattern.SetValue($Value)
            return [pscustomobject]@{ verification = $null }
        }
    } catch {}
    if (-not (Test-OrcaRangeValueWritable $Element)) { return $null }
    $range = $Element.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $number = 0.0
    if (-not [double]::TryParse($Value, [Globalization.NumberStyles]::Float, $culture, [ref]$number) -or [double]::IsNaN($number)) {
        throw "value must be a number for this range control"
    }
    $minimum = [double]$range.Current.Minimum
    $maximum = [double]$range.Current.Maximum
    if ($number -lt $minimum -or $number -gt $maximum) {
        throw "value $Value is outside this range control's $($minimum.ToString($culture))..$($maximum.ToString($culture))"
    }
    $range.SetValue($number)
    # Why: Chromium applies the write asynchronously, so poll briefly like macOS's settled readback.
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        $actual = Get-OrcaRangeValueText $Element
        $matched = Test-OrcaRangeValueMatches $actual $number
        if ($matched -or $stopwatch.ElapsedMilliseconds -ge 500) { break }
        Start-Sleep -Milliseconds 25
    }
    $verification = if ($matched) {
        [pscustomobject]@{ state = "verified"; property = "value"; expected = $Value; actualPreview = $actual }
    } elseif ([string]::IsNullOrEmpty($actual)) {
        # Why: a failed read is not evidence the write failed; only a read-back number can contradict it.
        [pscustomobject]@{ state = "unverified"; reason = "readback_unsupported"; expected = $Value }
    } else {
        [pscustomobject]@{ state = "unverified"; reason = "value_mismatch"; expected = $Value; actualPreview = $actual }
    }
    [pscustomobject]@{ verification = $verification }
}

function Get-OrcaScrollPattern($Element, $RootElement, [bool]$Vertical) {
    $rootId = Get-OrcaRuntimeId $RootElement
    $current = $Element
    # Why: an item's ScrollPattern lives on its list or viewport, the same container a wheel at its center would scroll.
    while ($null -ne $current) {
        try {
            $pattern = $current.GetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern)
            $scrollable = if ($Vertical) { $pattern.Current.VerticallyScrollable } else { $pattern.Current.HorizontallyScrollable }
            if ($scrollable) { return $pattern }
        } catch {}
        if (Test-OrcaSameRuntimeId (Get-OrcaRuntimeId $current) $rootId) { break }
        $current = try { [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($current) } catch { $null }
    }
    $null
}

function Test-OrcaElementWithin($Element, $RootElement) {
    $rootId = Get-OrcaRuntimeId $RootElement
    $current = $Element
    for ($depth = 0; $null -ne $current -and $depth -le $MaxDepth; $depth++) {
        if (Test-OrcaSameRuntimeId (Get-OrcaRuntimeId $current) $rootId) { return $true }
        $current = try { [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($current) } catch { $null }
    }
    $false
}

# The element a wheel at this screen point would scroll: what is drawn there, else (when another window covers it)
# the innermost on-screen scroll container under it.
function Find-OrcaScrollContainerAt($RootElement, [double]$ScreenX, [double]$ScreenY, [bool]$Vertical) {
    try {
        $hit = [Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point $ScreenX, $ScreenY))
        if (Test-OrcaElementWithin $hit $RootElement) { return $hit }
    } catch {}
    $candidates = @($RootElement)
    try {
        $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty, $true)
        $found = $RootElement.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
        for ($i = 0; $i -lt $found.Count; $i++) { $candidates += $found.Item($i) }
    } catch {}
    $best = $null
    $bestArea = [double]::PositiveInfinity
    foreach ($candidate in $candidates) {
        try {
            if ($candidate.Current.IsOffscreen) { continue }
            $rect = $candidate.Current.BoundingRectangle
            if ($rect.IsEmpty -or $ScreenX -lt $rect.X -or $ScreenY -lt $rect.Y -or $ScreenX -ge $rect.X + $rect.Width -or $ScreenY -ge $rect.Y + $rect.Height) { continue }
            $pattern = $candidate.GetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern)
            $scrollable = if ($Vertical) { $pattern.Current.VerticallyScrollable } else { $pattern.Current.HorizontallyScrollable }
            $area = $rect.Width * $rect.Height
            # Why: FindAll lists ancestors first, so a tie goes to the nested viewport.
            if ($scrollable -and $area -le $bestArea) { $best = $candidate; $bestArea = $area }
        } catch {}
    }
    $best
}

function Get-OrcaScrollPercent($Pattern, [bool]$Vertical) {
    try {
        if ($Vertical) { return [double]$Pattern.Current.VerticalScrollPercent }
        [double]$Pattern.Current.HorizontalScrollPercent
    } catch {
        $null
    }
}

function Get-OrcaScrollViewSize($Pattern, [bool]$Vertical) {
    try {
        if ($Vertical) { return [double]$Pattern.Current.VerticalViewSize }
        [double]$Pattern.Current.HorizontalViewSize
    } catch {
        $null
    }
}

function Wait-OrcaScrollPercentChange($Pattern, [bool]$Vertical, $Before) {
    # Why: WPF and Chromium move the viewport after the call returns, so poll briefly for the new position.
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        $after = Get-OrcaScrollPercent $Pattern $Vertical
        if ($after -ne $Before -or $stopwatch.ElapsedMilliseconds -ge 500) { return $after }
        Start-Sleep -Milliseconds 25
    }
}

# Moves a fraction of a page by scroll percentage, where one page is the visible share of the content.
function Invoke-OrcaScrollPercent($Pattern, [bool]$Vertical, [bool]$Forward, [double]$Pages, [double]$Before) {
    $viewSize = Get-OrcaScrollViewSize $Pattern $Vertical
    if ($null -eq $viewSize -or $viewSize -le 0 -or $viewSize -ge 100) { return $false }
    # Why: scroll percent spans the hidden part only, so one view is viewSize / (100 - viewSize) of that range.
    $step = $Pages * 100 * $viewSize / (100 - $viewSize)
    $target = [Math]::Min(100.0, [Math]::Max(0.0, $(if ($Forward) { $Before + $step } else { $Before - $step })))
    if ($target -eq $Before) { return $true }
    $unchanged = [Windows.Automation.ScrollPattern]::NoScroll
    try {
        if ($Vertical) { $Pattern.SetScrollPercent($unchanged, $target) } else { $Pattern.SetScrollPercent($target, $unchanged) }
    } catch {
        return $false
    }
    # Why: the target differs from the start, so an unmoved position means the provider ignored the write.
    $after = Wait-OrcaScrollPercentChange $Pattern $Vertical $Before
    $null -ne $after -and $after -ne $Before
}

# Why: ScrollPattern on a list box focuses it first, which activates its background window; LB_SETTOPINDEX pages the
# list itself. A page is the rows the list shows.
function Invoke-OrcaNativeListScroll($Element, $RootElement, $Process, [string]$Direction, [double]$Pages) {
    if ($null -eq $Process -or $Direction -notin @("up", "down")) { return $false }
    $rootId = Get-OrcaRuntimeId $RootElement
    $current = $Element
    $list = $null
    # Why: an item scrolls with its list box, the window a wheel at its center would scroll.
    while ($null -ne $current -and $null -eq $list) {
        $list = Get-OrcaNativeControl $current $Process "ListBox"
        if (Test-OrcaSameRuntimeId (Get-OrcaRuntimeId $current) $rootId) { break }
        $current = try { [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($current) } catch { $null }
    }
    if ($null -eq $list) { return $false }
    # Why: rows of an LBS_OWNERDRAWVARIABLE list differ in height, so a page can't be counted in rows, and an
    # LBS_MULTICOLUMN list pages sideways.
    if (([OrcaDesktopWin32]::GetWindowLong($list, -16) -band 0x0220) -ne 0) { return $false }
    $top = [OrcaDesktopWin32]::SendControlMessage($list, 0x018E, [IntPtr]::Zero, [IntPtr]::Zero)
    $count = [OrcaDesktopWin32]::SendControlMessage($list, 0x018B, [IntPtr]::Zero, [IntPtr]::Zero)
    $itemHeight = [OrcaDesktopWin32]::SendControlMessage($list, 0x01A1, [IntPtr]::Zero, [IntPtr]::Zero)
    if ($null -eq $top -or $null -eq $count -or $null -eq $itemHeight -or $itemHeight -le 0 -or $count -le 0) { return $false }
    $rows = [Math]::Max(1, [Math]::Floor([OrcaDesktopWin32]::GetClientHeight($list) / $itemHeight))
    $step = [int][Math]::Max(1, [Math]::Round($rows * $Pages))
    $target = if ($Direction -eq "down") { $top + $step } else { $top - $step }
    # Why: a list that shows every row leaves the scroll to an enclosing ScrollPattern.
    if ($count -le $rows) { return $false }
    $target = [Math]::Max(0, [Math]::Min($count - $rows, $target))
    # Why: at that end already there is nothing left to move, as ScrollPattern reports at the end of its content.
    if ($target -eq $top) { return $true }
    if ($null -eq [OrcaDesktopWin32]::SendControlMessage($list, 0x0197, [IntPtr][int]$target, [IntPtr]::Zero)) {
        throw "window_not_responding: the list did not answer in time; it may still scroll, so run get-app-state before retrying"
    }
    $true
}

function Invoke-OrcaScrollPattern($Element, $RootElement, $Process, [string]$Direction, [double]$Pages) {
    if ($null -eq $Element) { return $false }
    if (Invoke-OrcaNativeListScroll $Element $RootElement $Process $Direction $Pages) { return $true }
    $vertical = $Direction -in @("up", "down")
    $forward = $Direction -in @("down", "right")
    $pattern = Get-OrcaScrollPattern $Element $RootElement $vertical
    if ($null -eq $pattern) { return $false }
    # Why: without a readable position nothing can tell the end of the content from a refused scroll.
    $before = Get-OrcaScrollPercent $pattern $vertical
    if ($null -eq $before -or $before -lt 0) { return $false }
    if ($Pages -ne [Math]::Floor($Pages)) { return Invoke-OrcaScrollPercent $pattern $vertical $forward $Pages $before }
    $amount = if ($forward) { [Windows.Automation.ScrollAmount]::LargeIncrement } else { [Windows.Automation.ScrollAmount]::LargeDecrement }
    $none = [Windows.Automation.ScrollAmount]::NoAmount
    for ($page = 0; $page -lt $Pages; $page++) {
        try {
            if ($vertical) { $pattern.Scroll($none, $amount) } else { $pattern.Scroll($amount, $none) }
        } catch {
            # Why: a refusal before any page moved means ScrollPattern can't do it; after that it is the end of the content.
            return $page -gt 0
        }
        $after = Wait-OrcaScrollPercentChange $pattern $vertical $before
        if ($null -eq $after -or $after -eq $before) {
            # Why: a first page that doesn't move away from the end means the provider ignored it; later ones reached the end.
            $atEnd = if ($forward) { $before -ge 99.99 } else { $before -le 0.01 }
            if ($page -eq 0 -and -not $atEnd) { return $false }
            break
        }
        $before = $after
    }
    $true
}

function Get-OrcaRequiredNumber($Value, [string]$Name) {
    if ($null -eq $Value) { throw "$Name is required" }
    $number = [double]$Value
    if ([double]::IsNaN($number) -or [double]::IsInfinity($number)) {
        throw "$Name must be a finite number"
    }
    $number
}

function Get-OrcaPositiveInteger($Value, [string]$Name) {
    if ($null -eq $Value) { $Value = 1 }
    $number = [int]$Value
    if ($number -le 0) { throw "$Name must be a positive integer" }
    $number
}

function Get-OrcaPositiveNumber($Value, [string]$Name) {
    if ($null -eq $Value) { $Value = 1 }
    $number = Get-OrcaRequiredNumber $Value $Name
    if ($number -le 0) { throw "$Name must be a positive number" }
    $number
}

function Get-OrcaRequiredString($Value, [string]$Name) {
    if ($null -eq $Value) { throw "$Name is required" }
    $text = [string]$Value
    if ($text.Length -eq 0) { throw "$Name is required" }
    $text
}

function Assert-OrcaElementFound($Element, $Record) {
    if ($null -ne $Record -and $null -eq $Element) { throw "stale element frame; run get-app-state again and use a fresh element index" }
}

# Screen point for real mouse input: the element's center when the request names one, else window-local x/y.
function Get-OrcaPointerPoint($Element, $Record, $X, $Y, [string]$XName, [string]$YName, $WindowFrame) {
    if ($null -ne $Record) {
        $point = Get-OrcaElementScreenPoint $Element
        if ($null -eq $point) { throw "stale element frame; run get-app-state again and use a fresh element index" }
        $screenX = [int]$point.x
        $screenY = [int]$point.y
    } else {
        $localX = Get-OrcaRequiredNumber $X $XName
        $localY = Get-OrcaRequiredNumber $Y $YName
        $screenX = [int][Math]::Round($WindowFrame.x + $localX)
        $screenY = [int][Math]::Round($WindowFrame.y + $localY)
    }
    if (
        $screenX -lt $WindowFrame.x -or
        $screenY -lt $WindowFrame.y -or
        $screenX -ge ($WindowFrame.x + $WindowFrame.width) -or
        $screenY -ge ($WindowFrame.y + $WindowFrame.height)
    ) {
        throw "point is outside the target window"
    }
    @{
        x = $screenX
        y = $screenY
    }
}

function Get-OrcaElementScreenPoint($Element) {
    if ($null -eq $Element) { return $null }
    try {
        $rect = $Element.Current.BoundingRectangle
        if ($rect.Width -gt 0 -and $rect.Height -gt 0) {
            return @{
                x = [int][Math]::Round($rect.X + ($rect.Width / 2))
                y = [int][Math]::Round($rect.Y + ($rect.Height / 2))
            }
        }
    } catch {}
    $null
}

# 目标点所在的、属于目标进程的最深子窗口；元素自带句柄时优先用它，避免受 z 序遮挡影响。
function Get-OrcaBackgroundTargetWindow($Element, [IntPtr]$RootHandle, [int]$ProcessId, [double]$ScreenX, [double]$ScreenY) {
    if ($null -ne $Element) {
        $native = try { [IntPtr][int64]$Element.Current.NativeWindowHandle } catch { [IntPtr]::Zero }
        if ($native -ne [IntPtr]::Zero) {
            Assert-OrcaWindowOwner $native $ProcessId
            return $native
        }
    }
    $handle = [OrcaDesktopWin32]::FindDeepestChildAt($RootHandle, $ProcessId, [int][Math]::Round($ScreenX), [int][Math]::Round($ScreenY))
    if ($handle -eq [IntPtr]::Zero) { $handle = $RootHandle }
    Assert-OrcaWindowOwner $handle $ProcessId
    $handle
}

function Send-OrcaBackgroundMouseMessage([IntPtr]$WindowHandle, [uint32]$Message, [int]$ClientX, [int]$ClientY, [int]$KeyState) {
    if (-not [OrcaDesktopWin32]::PostMouse($WindowHandle, $Message, $ClientX, $ClientY, $KeyState)) {
        throw "background_unavailable: the target window rejected a background mouse message; part of the input may already be delivered, so re-snapshot before retrying. Ask the user before using --restore-window."
    }
}

# 后台点击：向目标子窗口发送 WM_MOUSEMOVE/WM_*BUTTONDOWN/WM_*BUTTONUP，客户端坐标，绝不移动真实鼠标。
function Send-OrcaBackgroundMouseClick([IntPtr]$WindowHandle, [int]$ScreenX, [int]$ScreenY, [string]$Button, [int]$Count, [string]$Modifiers, [int]$HoldMs = -1) {
    if (-not [string]::IsNullOrWhiteSpace($Modifiers)) {
        throw "background_unavailable: a click with modifiers needs the real keyboard, which would leave the background; nothing was sent. Ask the user before retrying with --restore-window."
    }
    $client = [OrcaDesktopWin32]::ScreenToClientPoint($WindowHandle, $ScreenX, $ScreenY)
    if ($null -eq $client) {
        throw "background_unavailable: the target window no longer exists; nothing was sent"
    }
    $buttonName = if ([string]::IsNullOrWhiteSpace($Button)) { "left" } else { $Button.ToLowerInvariant() }
    switch ($buttonName) {
        "left" { $down = 0x0201; $up = 0x0202; $double = 0x0203; $state = 0x0001 }
        "right" { $down = 0x0204; $up = 0x0205; $double = 0x0206; $state = 0x0002 }
        "middle" { $down = 0x0207; $up = 0x0208; $double = 0x0209; $state = 0x0010 }
        default { throw "unsupported mouse button: $Button" }
    }
    $hold = if ($HoldMs -ge 0) { $HoldMs } else { 25 }
    Send-OrcaBackgroundMouseMessage $WindowHandle 0x0200 $client[0] $client[1] 0
    for ($i = 0; $i -lt $Count; $i++) {
        # 第二次按下发送 WM_*BUTTONDBLCLK，应用才会按双击处理。
        $pressMessage = if ($i -eq 0) { $down } else { $double }
        Send-OrcaBackgroundMouseMessage $WindowHandle $pressMessage $client[0] $client[1] $state
        Start-Sleep -Milliseconds $hold
        Send-OrcaBackgroundMouseMessage $WindowHandle $up $client[0] $client[1] 0
        if ($i + 1 -lt $Count) { Start-Sleep -Milliseconds 35 }
    }
    # PostMessage is asynchronous; give the target a moment so the follow-up snapshot reflects it.
    Start-Sleep -Milliseconds 50
}

# 后台拖拽：按住消息 + 多次移动消息 + 松开消息，全部发往起点控件，坐标始终是它的客户端坐标。
function Send-OrcaBackgroundDrag([IntPtr]$WindowHandle, [double]$FromX, [double]$FromY, [double]$ToX, [double]$ToY, [string]$Button = "left", [int]$Steps = 0, [double]$DurationMs = 0) {
    $start = [OrcaDesktopWin32]::ScreenToClientPoint($WindowHandle, [int][Math]::Round($FromX), [int][Math]::Round($FromY))
    if ($null -eq $start) {
        throw "background_unavailable: the drag source no longer exists; nothing was sent"
    }
    $buttonName = if ([string]::IsNullOrWhiteSpace($Button)) { "left" } else { $Button.ToLowerInvariant() }
    switch ($buttonName) {
        "left" { $down = 0x0201; $up = 0x0202; $moveState = 0x0001 }
        "right" { $down = 0x0204; $up = 0x0205; $moveState = 0x0002 }
        "middle" { $down = 0x0207; $up = 0x0208; $moveState = 0x0010 }
        default { throw "unsupported mouse button: $Button" }
    }
    $stepCount = if ($Steps -gt 0) { $Steps } else { 12 }
    $delay = if ($DurationMs -gt 0) { [Math]::Max(0, [int][Math]::Round($DurationMs / $stepCount)) } else { 20 }
    Send-OrcaBackgroundMouseMessage $WindowHandle 0x0200 $start[0] $start[1] 0
    Start-Sleep -Milliseconds 50
    Send-OrcaBackgroundMouseMessage $WindowHandle $down $start[0] $start[1] $moveState
    try {
        for ($step = 1; $step -le $stepCount; $step++) {
            $screenX = [int][Math]::Round($FromX + (($ToX - $FromX) * $step / $stepCount))
            $screenY = [int][Math]::Round($FromY + (($ToY - $FromY) * $step / $stepCount))
            $client = [OrcaDesktopWin32]::ScreenToClientPoint($WindowHandle, $screenX, $screenY)
            if ($null -eq $client) {
                throw "background_unavailable: the drag source disappeared mid-drag; re-snapshot before retrying"
            }
            Send-OrcaBackgroundMouseMessage $WindowHandle 0x0200 $client[0] $client[1] $moveState
            Start-Sleep -Milliseconds $delay
        }
    } finally {
        # 即使中途失败也补发松开消息，避免目标一直停在按下状态。
        $end = [OrcaDesktopWin32]::ScreenToClientPoint($WindowHandle, [int][Math]::Round($ToX), [int][Math]::Round($ToY))
        if ($null -eq $end) { $end = $start }
        try { [void][OrcaDesktopWin32]::PostMouse($WindowHandle, $up, $end[0], $end[1], 0) } catch {}
    }
}

# 后台滚轮：WM_MOUSEWHEEL/WM_MOUSEHWHEEL 的 lParam 是屏幕坐标，不移动真实鼠标。
function Send-OrcaBackgroundWheel([IntPtr]$WindowHandle, [int]$ScreenX, [int]$ScreenY, [bool]$Horizontal, [int]$Delta) {
    $message = if ($Horizontal) { 0x020E } else { 0x020A }
    $wParam = [IntPtr](($Delta -band 0xffff) -shl 16)
    $lParam = [IntPtr]((($ScreenY -band 0xffff) -shl 16) -bor ($ScreenX -band 0xffff))
    if (-not [OrcaDesktopWin32]::PostMessage($WindowHandle, $message, $wParam, $lParam)) {
        throw "background_unavailable: the target window rejected a background wheel message; nothing was sent. Ask the user before retrying with --restore-window."
    }
}

# 紧邻输入发送前后采样前台窗口和鼠标坐标，作为“后台操作未抢前台/未移动鼠标”的可审计证据。
function New-OrcaInputEvidence([IntPtr]$ForegroundBefore, $CursorBefore, $CursorAfter) {
    $foregroundAfter = [OrcaDesktopWin32]::GetForegroundWindow()
    $beforeOwner = [uint32]0
    [void][OrcaDesktopWin32]::GetWindowThreadProcessId($ForegroundBefore, [ref]$beforeOwner)
    $afterOwner = [uint32]0
    [void][OrcaDesktopWin32]::GetWindowThreadProcessId($foregroundAfter, [ref]$afterOwner)
    $cursorBeforeValue = if ($null -ne $CursorBefore) { @{ x = [int]$CursorBefore.X; y = [int]$CursorBefore.Y } } else { $null }
    $cursorAfterValue = if ($null -ne $CursorAfter) { @{ x = [int]$CursorAfter.X; y = [int]$CursorAfter.Y } } else { $null }
    [pscustomobject]@{
        foregroundBefore = [int64]$ForegroundBefore
        foregroundBeforePid = [int]$beforeOwner
        foregroundBeforeTitle = [OrcaDesktopWin32]::GetWindowTitle($ForegroundBefore)
        foregroundAfter = [int64]$foregroundAfter
        foregroundAfterPid = [int]$afterOwner
        foregroundAfterTitle = [OrcaDesktopWin32]::GetWindowTitle($foregroundAfter)
        cursorBefore = $cursorBeforeValue
        cursorAfter = $cursorAfterValue
    }
}

function Send-OrcaMouseClick([int]$ScreenX, [int]$ScreenY, [string]$Button, [int]$Count, [string]$Modifiers, [int]$HoldMs = -1) {
    [void][OrcaDesktopWin32]::SetCursorPos($ScreenX, $ScreenY)
    $buttonName = if ([string]::IsNullOrWhiteSpace($Button)) { "left" } else { $Button.ToLowerInvariant() }
    switch ($buttonName) {
        "left" { $down = $MouseEvents.LeftDown; $up = $MouseEvents.LeftUp }
        "right" { $down = $MouseEvents.RightDown; $up = $MouseEvents.RightUp }
        "middle" { $down = $MouseEvents.MiddleDown; $up = $MouseEvents.MiddleUp }
        default { throw "unsupported mouse button: $Button" }
    }

    $modifierKeys = @(Get-OrcaClickModifierVirtualKeys $Modifiers)
    $clickCount = Get-OrcaPositiveInteger $Count "click_count"
    $hold = if ($HoldMs -ge 0) { $HoldMs } else { 35 }
    if ($modifierKeys.Count -eq 0) {
        for ($i = 0; $i -lt $clickCount; $i++) {
            [OrcaDesktopWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds $hold
            [OrcaDesktopWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
            if ($i + 1 -lt $clickCount) { Start-Sleep -Milliseconds 35 }
        }
        return
    }
    for ($i = 0; $i -lt $clickCount; $i++) {
        [OrcaDesktopWin32]::SendModifiedClick(
            [byte[]]$modifierKeys,
            [uint32]$down,
            [uint32]$up,
            $hold
        )
        if ($i + 1 -lt $clickCount) { Start-Sleep -Milliseconds 35 }
    }
}

function Send-OrcaDrag($From, $To, [string]$Button = "left", [int]$Steps = 0, [double]$DurationMs = 0, [string]$Modifiers = "") {
    $startX = [int]$From.x
    $startY = [int]$From.y
    $endX = [int]$To.x
    $endY = [int]$To.y
    $buttonName = if ([string]::IsNullOrWhiteSpace($Button)) { "left" } else { $Button.ToLowerInvariant() }
    switch ($buttonName) {
        "left" { $down = $MouseEvents.LeftDown; $up = $MouseEvents.LeftUp }
        "right" { $down = $MouseEvents.RightDown; $up = $MouseEvents.RightUp }
        "middle" { $down = $MouseEvents.MiddleDown; $up = $MouseEvents.MiddleUp }
        default { throw "unsupported mouse button: $Button" }
    }
    $modifierKeys = @(Get-OrcaClickModifierVirtualKeys $Modifiers)
    $stepCount = if ($Steps -gt 0) { $Steps } else { 12 }
    $delay = if ($DurationMs -gt 0) { [Math]::Max(0, [int][Math]::Round($DurationMs / $stepCount)) } else { 20 }
    [void][OrcaDesktopWin32]::SetCursorPos($startX, $startY)
    # 让目标先处理 hover，再按下；否则部分列表/画布会忽略紧接着的拖拽。
    Start-Sleep -Milliseconds 50
    $heldModifiers = @()
    try {
        foreach ($vk in $modifierKeys) {
            if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$vk, $true)) { throw "SendInput did not hold the drag modifier" }
            $heldModifiers += [int]$vk
        }
        [OrcaDesktopWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
        try {
            for ($step = 1; $step -le $stepCount; $step++) {
                $x = [int][Math]::Round($startX + (($endX - $startX) * $step / $stepCount))
                $y = [int][Math]::Round($startY + (($endY - $startY) * $step / $stepCount))
                [void][OrcaDesktopWin32]::SetCursorPos($x, $y)
                Start-Sleep -Milliseconds $delay
            }
        } finally {
            # 任何中断都必须抬起按键，避免把用户的鼠标留在按下状态。
            [OrcaDesktopWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
        }
    } finally {
        for ($i = $heldModifiers.Count - 1; $i -ge 0; $i--) {
            [void][OrcaDesktopWin32]::SendVirtualKey([int]$heldModifiers[$i], $false)
        }
    }
}

function Send-OrcaText([IntPtr]$WindowHandle, [string]$Text) {
    Assert-OrcaStillFocused $WindowHandle
    if (-not [OrcaDesktopWin32]::SendUnicodeText($Text)) {
        throw "SendInput did not deliver the text; inspect the field before retrying"
    }
}

function Get-OrcaVirtualKey([string]$Key) {
    $normalized = $Key.ToLowerInvariant()
    $map = @{
        "return" = 0x0D; "enter" = 0x0D; "tab" = 0x09; "escape" = 0x1B; "esc" = 0x1B
        "backspace" = 0x08; "delete" = 0x2E; "space" = 0x20; "left" = 0x25
        "up" = 0x26; "right" = 0x27; "down" = 0x28; "home" = 0x24; "end" = 0x23
    }
    if ($map.ContainsKey($normalized)) { return $map[$normalized] }
    if ($normalized.Length -eq 1) { return [int][char]$normalized.ToUpperInvariant()[0] }
    throw "Unsupported key: $Key"
}

# 后台按键的键值：命名键带可选的 WM_CHAR 字符；普通字符用当前键盘布局的 VkKeyScan。
function Get-OrcaKeySpec([string]$Key) {
    $normalized = $Key.ToLowerInvariant()
    $named = @{
        "return" = @{ vk = 0x0D; char = "`r"; shifted = $false }
        "enter" = @{ vk = 0x0D; char = "`r"; shifted = $false }
        "tab" = @{ vk = 0x09; char = "`t"; shifted = $false }
        "escape" = @{ vk = 0x1B; char = [string][char]27; shifted = $false }
        "esc" = @{ vk = 0x1B; char = [string][char]27; shifted = $false }
        "backspace" = @{ vk = 0x08; char = [string][char]8; shifted = $false }
        "delete" = @{ vk = 0x2E; char = $null; shifted = $false }
        "space" = @{ vk = 0x20; char = " "; shifted = $false }
        "left" = @{ vk = 0x25; char = $null; shifted = $false }
        "up" = @{ vk = 0x26; char = $null; shifted = $false }
        "right" = @{ vk = 0x27; char = $null; shifted = $false }
        "down" = @{ vk = 0x28; char = $null; shifted = $false }
        "home" = @{ vk = 0x24; char = $null; shifted = $false }
        "end" = @{ vk = 0x23; char = $null; shifted = $false }
        "pageup" = @{ vk = 0x21; char = $null; shifted = $false }
        "page_up" = @{ vk = 0x21; char = $null; shifted = $false }
        "pagedown" = @{ vk = 0x22; char = $null; shifted = $false }
        "page_down" = @{ vk = 0x22; char = $null; shifted = $false }
        "insert" = @{ vk = 0x2D; char = $null; shifted = $false }
    }
    if ($named.ContainsKey($normalized)) { return $named[$normalized] }
    if ($Key.Length -eq 1) {
        $character = [char]$Key
        $scan = [OrcaDesktopWin32]::GetVirtualKeyForChar($character)
        if ($scan -lt 0) { throw "Unsupported key: $Key" }
        $vk = $scan -band 0xff
        $shifted = (($scan -shr 8) -band 1) -ne 0
        return @{ vk = $vk; char = [string]$character; shifted = $shifted }
    }
    throw "Unsupported key: $Key"
}

function Send-OrcaKeyMessage([IntPtr]$Target, [uint32]$Message, [int]$VirtualKey, [bool]$Alt) {
    $scan = [OrcaDesktopWin32]::GetScanCode($VirtualKey)
    if (-not [OrcaDesktopWin32]::SendKeyMessage($Target, $Message, $VirtualKey, $scan, $Alt)) {
        throw "background_unavailable: the target control did not acknowledge a background key message; it may already be delivered, so re-snapshot before retrying. Ask the user before using --restore-window."
    }
}

# 默认按键路径：向目标线程当前焦点控件同步发送 WM_KEYDOWN/WM_CHAR/WM_KEYUP，绝不使用全局 SendKeys。
# 同步发送可避免目标消息循环把注入的 WM_KEYDOWN 再翻译成一条 WM_CHAR（字符会被输入两次）。
function Send-OrcaBackgroundKey([IntPtr]$WindowHandle, $Process, [string]$Key, [bool]$Hotkey) {
    $target = [OrcaDesktopWin32]::GetKeyboardTarget($WindowHandle, [int]$Process.Id)
    Assert-OrcaWindowOwner $target ([int]$Process.Id)
    if ($Hotkey) {
        $parts = @($Key.Split("+") | ForEach-Object { $_.Trim() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        if ($parts.Count -lt 2) { throw "Unsupported hotkey: $Key" }
        $keySpec = Get-OrcaKeySpec $parts[$parts.Count - 1]
        $modifierNames = @($parts[0..($parts.Count - 2)])
        $modifiers = @($modifierNames | ForEach-Object { Get-OrcaModifierVirtualKey $_ })
        $alt = @($modifierNames | Where-Object { $_.ToLowerInvariant() -in @("alt", "option") }).Count -gt 0
        $keyDown = if ($alt) { 0x0104 } else { 0x0100 }
        $keyUp = if ($alt) { 0x0105 } else { 0x0101 }
        for ($i = 0; $i -lt $modifiers.Count; $i++) {
            $modifierMessage = if ($modifiers[$i] -eq 0x12) { 0x0104 } else { 0x0100 }
            Send-OrcaKeyMessage $target $modifierMessage $modifiers[$i] $alt
        }
        Send-OrcaKeyMessage $target $keyDown $keySpec.vk $alt
        Send-OrcaKeyMessage $target $keyUp $keySpec.vk $alt
        for ($i = $modifiers.Count - 1; $i -ge 0; $i--) {
            $modifierMessage = if ($modifiers[$i] -eq 0x12) { 0x0105 } else { 0x0101 }
            Send-OrcaKeyMessage $target $modifierMessage $modifiers[$i] $alt
        }
        return
    }
    $spec = Get-OrcaKeySpec $Key
    $shift = [int]0x10
    if ($spec.shifted) { Send-OrcaKeyMessage $target 0x0100 $shift $false }
    Send-OrcaKeyMessage $target 0x0100 $spec.vk $false
    if (-not [string]::IsNullOrEmpty([string]$spec.char)) {
        $character = [int][char]$spec.char
        if (-not [OrcaDesktopWin32]::SendCharMessage($target, $character)) {
            throw "background_unavailable: the target control did not acknowledge a background character message; it may already be delivered, so re-snapshot before retrying."
        }
    }
    Send-OrcaKeyMessage $target 0x0101 $spec.vk $false
    if ($spec.shifted) { Send-OrcaKeyMessage $target 0x0101 $shift $false }
}

function Assert-OrcaStillFocused([IntPtr]$WindowHandle) {
    # Why: keys go to whatever is in front, so a user switching windows since the focus check must not receive them.
    if (-not (Test-OrcaWindowFocused $WindowHandle)) {
        throw "window_not_focused: the target window lost focus before the keys were sent; nothing was sent"
    }
}

function Send-OrcaKey([IntPtr]$WindowHandle, [string]$Key) {
    Assert-OrcaStillFocused $WindowHandle
    $spec = Get-OrcaKeySpec $Key
    $shiftHeld = $false
    if ($spec.shifted) {
        if (-not [OrcaDesktopWin32]::SendVirtualKey(0x10, $true)) { throw "SendInput did not hold Shift" }
        $shiftHeld = $true
    }
    try {
        if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$spec.vk, $true)) { throw "SendInput did not press the key" }
        if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$spec.vk, $false)) { throw "SendInput did not release the key" }
    } finally {
        if ($shiftHeld) { [void][OrcaDesktopWin32]::SendVirtualKey(0x10, $false) }
    }
}

function Get-OrcaModifierVirtualKey([string]$Modifier) {
    switch ($Modifier.ToLowerInvariant()) {
        { $_ -in @("ctrl", "control", "cmdorctrl", "commandorcontrol") } { return 0x11 }
        { $_ -in @("shift") } { return 0x10 }
        { $_ -in @("alt", "option") } { return 0x12 }
        { $_ -in @("meta", "super", "win", "cmd", "command") } { return 0x5B }
        default { throw "Unsupported modifier: $Modifier" }
    }
}

function Get-OrcaClickModifierVirtualKeys([string]$Modifiers) {
    if ([string]::IsNullOrWhiteSpace($Modifiers)) { return @() }
    $parts = @($Modifiers.Split("+") | ForEach-Object { $_.Trim() })
    $emptyParts = @($parts | Where-Object { [string]::IsNullOrWhiteSpace($_) })
    if ($parts.Count -eq 0 -or $emptyParts.Count -gt 0) {
        throw "Click modifiers require modifier keys only"
    }
    @($parts | ForEach-Object { Get-OrcaModifierVirtualKey $_ })
}

function Send-OrcaHotkey([IntPtr]$WindowHandle, [string]$KeySpec) {
    Assert-OrcaStillFocused $WindowHandle
    $parts = @($KeySpec.Split("+") | ForEach-Object { $_.Trim() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($parts.Count -lt 2) { throw "Unsupported hotkey: $KeySpec" }
    $key = [string]$parts[$parts.Count - 1]
    if ($key.Length -eq 1) { $key = $key.ToLowerInvariant() }
    $spec = Get-OrcaKeySpec $key
    $modifierKeys = @($parts[0..($parts.Count - 2)] | ForEach-Object { Get-OrcaModifierVirtualKey $_ })
    $held = @()
    try {
        foreach ($vk in $modifierKeys) {
            if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$vk, $true)) { throw "SendInput did not hold the hotkey modifier" }
            $held += [int]$vk
        }
        if ($spec.shifted -and ($held -notcontains 0x10)) {
            if (-not [OrcaDesktopWin32]::SendVirtualKey(0x10, $true)) { throw "SendInput did not hold Shift" }
            $held += 0x10
        }
        if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$spec.vk, $true)) { throw "SendInput did not press the hotkey" }
        if (-not [OrcaDesktopWin32]::SendVirtualKey([int]$spec.vk, $false)) { throw "SendInput did not release the hotkey" }
    } finally {
        for ($i = $held.Count - 1; $i -ge 0; $i--) {
            [void][OrcaDesktopWin32]::SendVirtualKey([int]$held[$i], $false)
        }
    }
}

# 剪贴板可能被其他进程短暂占用，重试而不是丢掉用户原有内容。
function Set-OrcaClipboardDataObject($DataObject) {
    $lastMessage = $null
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            [System.Windows.Forms.Clipboard]::SetDataObject($DataObject, $true)
            return $null
        } catch {
            $lastMessage = $_.Exception.GetBaseException().Message
        }
        Start-Sleep -Milliseconds (50 * ($attempt + 1))
    }
    $lastMessage
}

function Clear-OrcaClipboard {
    $lastMessage = $null
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            [System.Windows.Forms.Clipboard]::Clear()
            return $null
        } catch {
            $lastMessage = $_.Exception.GetBaseException().Message
        }
        Start-Sleep -Milliseconds (50 * ($attempt + 1))
    }
    $lastMessage
}

# Why: Clipboard.GetDataObject 是实时的，覆盖剪贴板后再读只能读到自己写的内容；
# 必须在写入前把每个格式的数据取出，放进新的 DataObject，之后才能恢复用户原来的内容。
function Save-OrcaClipboardSnapshot {
    $previous = $null
    try { $previous = [System.Windows.Forms.Clipboard]::GetDataObject() } catch {}
    if ($null -eq $previous) { return [pscustomobject]@{ hadPrevious = $false; data = $null; skipped = 0 } }
    $formats = @($previous.GetFormats($true))
    if ($formats.Count -eq 0) { return [pscustomobject]@{ hadPrevious = $false; data = $null; skipped = 0 } }
    $snapshot = New-Object System.Windows.Forms.DataObject
    $captured = 0
    foreach ($format in $formats) {
        try {
            $data = $previous.GetData($format, $true)
            if ($null -eq $data) { continue }
            $snapshot.SetData($format, $false, $data)
            $captured++
        } catch {}
    }
    $snapshotData = if ($captured -gt 0) { $snapshot } else { $null }
    [pscustomobject]@{
        hadPrevious = $true
        data = $snapshotData
        skipped = $formats.Count - $captured
    }
}

# 粘贴时先快照用户剪贴板，成功后恢复；恢复失败或只能部分恢复都要随动作结果明确报告。
function Send-OrcaPasteText([IntPtr]$WindowHandle, [string]$Text) {
    $original = Save-OrcaClipboardSnapshot
    $owned = New-Object System.Windows.Forms.DataObject
    $owned.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $Text)
    $setFailure = Set-OrcaClipboardDataObject $owned
    if ($null -ne $setFailure) {
        throw "clipboard_unavailable: could not put the text on the clipboard ($setFailure); nothing was pasted and the previous clipboard content was left untouched"
    }
    $pasteFailure = $null
    $restoreFailure = $null
    try {
        Send-OrcaHotkey $WindowHandle "Ctrl+v"
        # Why: the target reads the clipboard while handling the hotkey; restoring immediately could empty it first.
        Start-Sleep -Milliseconds 300
    } catch {
        $pasteFailure = $_.Exception.Message
    } finally {
        if ($original.hadPrevious) {
            $restoreFailure = if ($null -eq $original.data) {
                "the previous clipboard formats could not be read before pasting"
            } else {
                Set-OrcaClipboardDataObject $original.data
            }
        } else {
            $restoreFailure = Clear-OrcaClipboard
        }
    }
    if ($null -ne $restoreFailure) {
        $pasteDetail = if ($null -ne $pasteFailure) { " Paste also failed: $pasteFailure." } else { "" }
        throw "clipboard_restore_failed: the previous clipboard content could not be restored ($restoreFailure); tell the user before the clipboard is used again.$pasteDetail"
    }
    if ($null -ne $pasteFailure) { throw $pasteFailure }
    [pscustomobject]@{
        restored = $true
        reason = $null
        partial = ($original.hadPrevious -and $original.skipped -gt 0)
    }
}

function Invoke-OrcaSelectText($Element, [int]$Index, [string]$Text, [string]$SelectionType) {
    $pattern = $null
    if (-not $Element.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
        throw "element $Index does not support text selection (no TextPattern)"
    }
    $range = $pattern.DocumentRange.FindText($Text, $false, $false)
    if ($null -eq $range) {
        throw "text_not_found: the text was not found in element $Index; read a fresh snapshot and match the field text exactly"
    }
    $mode = if ([string]::IsNullOrWhiteSpace($SelectionType)) { "text" } else { $SelectionType.ToLowerInvariant() }
    switch ($mode) {
        "text" { }
        "cursor_before" { [void]$range.MoveEndpointByRange([Windows.Automation.Text.TextPatternRangeEndpoint]::End, $range, [Windows.Automation.Text.TextPatternRangeEndpoint]::Start) }
        "cursor_after" { [void]$range.MoveEndpointByRange([Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $range, [Windows.Automation.Text.TextPatternRangeEndpoint]::End) }
        default { throw "unsupported selection_type: $SelectionType" }
    }
    $range.Select()
    $selection = @($pattern.GetSelection())
    if ($selection.Count -eq 0) { throw "selection_failed: element $Index reported no selection after selecting" }
    $actual = [string]$selection[0].GetText(-1)
    if ($mode -eq "text") {
        if ($actual -cne $Text) { throw "selection_mismatch: element $Index selected '$actual' instead of '$Text'" }
    } elseif ($actual.Length -ne 0) {
        throw "selection_mismatch: element $Index did not collapse the caret as requested"
    }
    [pscustomobject]@{ state = "verified"; property = "selection"; reason = $null }
}

function Assert-OrcaWindowReference($WindowFrame, $ReferenceWidth, $ReferenceHeight) {
    if ($null -eq $ReferenceWidth -or $null -eq $ReferenceHeight) { return }
    $width = if ($null -ne $WindowFrame) { [double]$WindowFrame.width } else { 0 }
    $height = if ($null -ne $WindowFrame) { [double]$WindowFrame.height } else { 0 }
    if ([Math]::Abs($width - [double]$ReferenceWidth) -gt 1 -or [Math]::Abs($height - [double]$ReferenceHeight) -gt 1) {
        throw "window_changed: the target window was resized after the snapshot; take a new computer_snapshot before sending input"
    }
}

function Invoke-OrcaOperation($Operation) {
    $observe = if ($null -eq $Operation.observe -or [string]::IsNullOrWhiteSpace([string]$Operation.observe)) { "" } else { [string]$Operation.observe }
    $screenshotRequest = if ([bool]$Operation.noScreenshot -or $observe -in @("none", "tree")) { $null } else { Get-OrcaScreenshotRequest $Operation }
    if ($Operation.tool -eq "handshake") {
        return [pscustomobject]@{ ok = $true; capabilities = Get-OrcaHandshake }
    }
    if ($Operation.tool -eq "list_apps") {
        return [pscustomobject]@{ ok = $true; apps = @(Get-OrcaAppList $Operation.allowedMonitors) }
    }
    if ($Operation.tool -eq "list_windows") {
        $list = Get-OrcaWindowList $Operation.app $Operation.allowedMonitors
        return [pscustomobject]@{ ok = $true; app = $list.app; monitors = @($list.monitors); windows = @($list.windows) }
    }
    if ($Operation.tool -eq "launch_app") {
        return Invoke-OrcaLaunchApp $Operation
    }
    if ($Operation.tool -eq "get_app_state") {
        return [pscustomobject]@{ ok = $true; snapshot = New-OrcaSnapshot $Operation.app $screenshotRequest $Operation.windowId $Operation.windowIndex ([bool]$Operation.restoreWindow) $Operation.root $Operation.allowedMonitors ([int]$Operation.max_nodes) ([int]$Operation.max_depth) }
    }

    $process = Find-OrcaProcess $Operation.app
    Assert-OrcaInputAllowed $process
    $handle = Resolve-OrcaTargetWindow $process $Operation.windowId $Operation.windowIndex $Operation.allowedMonitors
    $root = Get-OrcaRootElement $process $handle
    # 业务原因：浏览器密码页里的输入可能写入或触发已保存的凭据；一律拒绝，且不发送任何输入。
    $sensitiveReason = Get-OrcaSensitiveTargetReason $process $root ([OrcaDesktopWin32]::GetWindowTitle($handle))
    if ($null -ne $sensitiveReason) {
        throw "sensitive_target: $sensitiveReason. Input and screenshots are blocked by design and nothing was sent; ask the user to perform this step, or read the tree with get-app-state (values are redacted)."
    }
    $restoreWindow = [bool]$Operation.restoreWindow
    $windowFrame = if ($null -ne $Operation.windowBounds) { $Operation.windowBounds } else { Get-OrcaWindowFrame $handle $root }
    Assert-OrcaWindowReference $windowFrame $Operation.referenceWindowWidth $Operation.referenceWindowHeight
    $element = Find-OrcaElement $root $Operation.element
    $fromElement = Find-OrcaElement $root $Operation.fromElement
    $toElement = Find-OrcaElement $root $Operation.toElement
    $typesIntoElement = $Operation.tool -eq "type_text" -and $null -ne $Operation.element
    # press_key/hotkey 默认走后台消息，不需要目标在前台；只有显式 restoreWindow 或需要真实焦点的
    # type_text/paste_text 才要求前台。
    $needsKeyboardFocus = (
        ($Operation.tool -in @("type_text", "paste_text") -and -not $typesIntoElement) -or
        ($Operation.tool -in @("press_key", "hotkey") -and $restoreWindow)
    )
    if ($needsKeyboardFocus) {
        $restoreFailure = if ($restoreWindow) { Restore-OrcaWindow $handle $root } else { $null }
        Assert-OrcaKeyboardFocus $handle $Operation $restoreFailure $process
    }
    $foregroundBefore = [OrcaDesktopWin32]::GetForegroundWindow()
    $cursorBeforeAction = Get-OrcaCursorPosition
    # Why: a stale or frameless target must fail before any refusal or raise; a minimized window has no frames until restored.
    $validatePointsBeforeRaise = -not [OrcaDesktopWin32]::IsIconic($handle)
    $action = $null
    # 后台消息路径必须报告 background；只有显式 restoreWindow 的前台路径才允许 foreground。
    $forcedDelivery = $null

    switch ($Operation.tool) {
        "click" {
            Assert-OrcaElementFound $element $Operation.element
            $clickCount = Get-OrcaPositiveInteger $Operation.click_count "click_count"
            $button = if ([string]::IsNullOrWhiteSpace([string]$Operation.mouse_button)) { "left" } else { ([string]$Operation.mouse_button).ToLowerInvariant() }
            if ($button -notin @("left", "right", "middle")) { throw "unsupported mouse button: $($Operation.mouse_button)" }
            $holdMs = if ($null -eq $Operation.hold_ms) { -1 } else { [int]$Operation.hold_ms }
            [void](Get-OrcaClickModifierVirtualKeys $Operation.modifiers)
            if ($null -ne $element -and (Test-OrcaElementDisabled $element)) {
                throw "element_not_enabled: element $($Operation.element.index) is disabled, so no input was sent; do what enables it first, then run get-app-state and retry once its line no longer lists disabled"
            }
            $pointerNeed = if (-not [string]::IsNullOrWhiteSpace([string]$Operation.modifiers)) { "a click with modifiers needs the real keyboard" }
                elseif ($null -eq $Operation.element) { "a click by coordinates is not offered by this element's UI Automation actions" }
                else { $null }
            if ($null -eq $pointerNeed) {
                # UWP 的 InvokePattern 会激活 ApplicationFrameHost 外框；默认后台路径改用鼠标消息。
                if (-not $restoreWindow -and $process.ProcessName -eq "ApplicationFrameHost") {
                    $pointerNeed = "UWP element $($Operation.element.index) uses background mouse messages"
                } elseif (Invoke-OrcaPrimaryAction $element $Operation.element.index $process) {
                    $action = [pscustomobject]@{ path = "accessibility"; actionName = "primaryAction"; fallbackReason = $null }
                    break
                } else {
                    $pointerNeed = "element $($Operation.element.index) has no Invoke, Select or Toggle action"
                }
            }
            $point = $null
            if ($validatePointsBeforeRaise) {
                $point = Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
            }
            if (-not $restoreWindow) {
                if ($null -eq $point) {
                    throw "background_unavailable: the target window is minimized, so no screen point can be resolved; nothing was sent. Ask the user before retrying with --restore-window."
                }
                # 默认后台路径：只向目标窗口发鼠标消息，不激活窗口、不移动真实鼠标。
                $target = Get-OrcaBackgroundTargetWindow $element $handle ([int]$process.Id) $point.x $point.y
                $cursorBeforeMessage = Get-OrcaCursorPosition
                Send-OrcaBackgroundMouseClick $target ([int][Math]::Round($point.x)) ([int][Math]::Round($point.y)) $button $clickCount $Operation.modifiers $holdMs
                $cursorAfterMessage = Get-OrcaCursorPosition
                $action = [pscustomobject]@{
                    path = "synthetic"
                    actionName = "postMessage"
                    fallbackReason = "actionUnsupported"
                    verification = [pscustomobject]@{ state = "unverified"; reason = "background_message" }
                }
                $action | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
                    New-OrcaInputEvidence $foregroundBefore $cursorBeforeMessage $cursorAfterMessage
                )
                $forcedDelivery = "background"
                break
            }
            $windowFrame = Restore-OrcaPointerWindow $process $handle $root
            Assert-OrcaWindowReference $windowFrame $Operation.referenceWindowWidth $Operation.referenceWindowHeight
            $point = Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
            $cursor = Get-OrcaCursorPosition
            try {
                Send-OrcaMouseClick $point.x $point.y $button $clickCount $Operation.modifiers $holdMs
            } finally {
                Restore-OrcaCursorPosition $cursor
            }
            $action = [pscustomobject]@{ path = "synthetic"; actionName = $null; fallbackReason = "actionUnsupported" }
            $forcedDelivery = "foreground"
        }
        "mouse_move" {
            Assert-OrcaElementFound $element $Operation.element
            $point = $null
            if ($validatePointsBeforeRaise) {
                $point = Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
            }
            if (-not $restoreWindow) {
                if ($null -eq $point) {
                    throw "background_unavailable: the target window is minimized, so no hover point can be resolved; nothing was sent. Ask the user before retrying with --restore-window."
                }
                $target = Get-OrcaBackgroundTargetWindow $element $handle ([int]$process.Id) $point.x $point.y
                $client = [OrcaDesktopWin32]::ScreenToClientPoint($target, [int][Math]::Round($point.x), [int][Math]::Round($point.y))
                if ($null -eq $client) {
                    throw "background_unavailable: the target window no longer exists; nothing was sent"
                }
                $cursorBeforeMessage = Get-OrcaCursorPosition
                if (-not [OrcaDesktopWin32]::PostMouse($target, 0x0200, $client[0], $client[1], 0)) {
                    throw "background_unavailable: the target window rejected a background hover message; nothing was sent"
                }
                $cursorAfterMessage = Get-OrcaCursorPosition
                $action = [pscustomobject]@{
                    path = "synthetic"
                    actionName = "mouseMove"
                    fallbackReason = $null
                    verification = [pscustomobject]@{ state = "unverified"; reason = "background_message" }
                }
                $action | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
                    New-OrcaInputEvidence $foregroundBefore $cursorBeforeMessage $cursorAfterMessage
                )
                $forcedDelivery = "background"
                break
            }
            $windowFrame = Restore-OrcaPointerWindow $process $handle $root
            Assert-OrcaWindowReference $windowFrame $Operation.referenceWindowWidth $Operation.referenceWindowHeight
            $point = Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
            [void][OrcaDesktopWin32]::SetCursorPos([int][Math]::Round($point.x), [int][Math]::Round($point.y))
            Start-Sleep -Milliseconds 60
            # 悬停需要保留指针位置：马上还原会触发 leave，菜单和 tooltip 会消失。
            $action = [pscustomobject]@{
                path = "synthetic"
                actionName = "mouseMove"
                fallbackReason = $null
                verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_input" }
            }
            $forcedDelivery = "foreground"
        }
        "perform_secondary_action" {
            if ($null -eq $element) { throw "unknown element_index" }
            if (-not (Invoke-OrcaNamedAction $element $Operation.action)) {
                throw "$($Operation.action) is not a valid secondary action"
            }
            $action = [pscustomobject]@{ path = "accessibility"; actionName = $Operation.action; fallbackReason = $null }
        }
        "scroll" {
            $deltaX = if ($null -ne $Operation.delta_lines_x) { [int]$Operation.delta_lines_x } else { 0 }
            $deltaY = if ($null -ne $Operation.delta_lines_y) { [int]$Operation.delta_lines_y } else { 0 }
            $precise = ($deltaX -ne 0 -or $deltaY -ne 0)
            $direction = if ($null -ne $Operation.direction) { [string]$Operation.direction } else { "" }
            $pages = 0.0
            $vertical = 0
            $horizontal = 0
            if ($precise) {
                # 一个滚轮刻度是 120；正数向上/向左，与 Windows 的 WHEEL_DELTA / HorizontalWheel 方向一致。
                $vertical = 120 * $deltaY
                $horizontal = 120 * $deltaX
            } else {
                $pages = Get-OrcaPositiveNumber $Operation.pages "pages"
                $scale = [int][Math]::Ceiling($pages)
                if ($direction -eq "down") { $vertical = -120 * $scale }
                elseif ($direction -eq "up") { $vertical = 120 * $scale }
                elseif ($direction -eq "left") { $horizontal = -120 * $scale }
                elseif ($direction -eq "right") { $horizontal = 120 * $scale }
                else { throw "unsupported scroll direction: $($Operation.direction)" }
            }
            Assert-OrcaElementFound $element $Operation.element
            $scrollTarget = $element
            if ($null -eq $Operation.element) {
                $at = if ($validatePointsBeforeRaise) { Get-OrcaPointerPoint $null $null $Operation.x $Operation.y "x" "y" $windowFrame } else { $null }
                if ($null -ne $at) {
                    $scrollTarget = Find-OrcaScrollContainerAt $root $at.x $at.y ($vertical -ne 0)
                }
            }
            if (-not $precise -and $null -ne $scrollTarget -and (Invoke-OrcaScrollPattern $scrollTarget $root $process $direction $pages)) {
                $action = [pscustomobject]@{ path = "accessibility"; actionName = "scroll"; fallbackReason = $null }
                break
            }
            if (-not $restoreWindow) {
                $point = if ($validatePointsBeforeRaise) {
                    Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
                } else {
                    $null
                }
                if ($null -eq $point) {
                    throw "background_unavailable: the target window is minimized, so no scroll point can be resolved; nothing was sent. Ask the user before retrying with --restore-window."
                }
                $target = Get-OrcaBackgroundTargetWindow $element $handle ([int]$process.Id) $point.x $point.y
                $cursorBeforeMessage = Get-OrcaCursorPosition
                $sx = [int][Math]::Round($point.x)
                $sy = [int][Math]::Round($point.y)
                for ($i = 0; $i -lt ([Math]::Abs($horizontal) / 120); $i++) {
                    Send-OrcaBackgroundWheel $target $sx $sy $true ([int][Math]::Sign($horizontal) * 120)
                }
                for ($i = 0; $i -lt ([Math]::Abs($vertical) / 120); $i++) {
                    Send-OrcaBackgroundWheel $target $sx $sy $false ([int][Math]::Sign($vertical) * 120)
                }
                $cursorAfterMessage = Get-OrcaCursorPosition
                $fallbackReason = if ($null -ne $Operation.element) { "actionUnsupported" } else { $null }
                $action = [pscustomobject]@{
                    path = "synthetic"
                    actionName = "postMessage"
                    fallbackReason = $fallbackReason
                    verification = [pscustomobject]@{ state = "unverified"; reason = "background_message" }
                }
                $action | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
                    New-OrcaInputEvidence $foregroundBefore $cursorBeforeMessage $cursorAfterMessage
                )
                $forcedDelivery = "background"
                break
            }
            # Why: the wheel scrolls whatever is under the pointer, so the window must be on top.
            $windowFrame = Restore-OrcaPointerWindow $process $handle $root
            Assert-OrcaWindowReference $windowFrame $Operation.referenceWindowWidth $Operation.referenceWindowHeight
            $point = Get-OrcaPointerPoint $element $Operation.element $Operation.x $Operation.y "x" "y" $windowFrame
            $cursor = Get-OrcaCursorPosition
            try {
                [void][OrcaDesktopWin32]::SetCursorPos([int][Math]::Round($point.x), [int][Math]::Round($point.y))
                for ($i = 0; $i -lt ([Math]::Abs($horizontal) / 120); $i++) {
                    [OrcaDesktopWin32]::mouse_event($MouseEvents.HorizontalWheel, 0, 0, ([int][Math]::Sign($horizontal) * 120), [UIntPtr]::Zero)
                }
                for ($i = 0; $i -lt ([Math]::Abs($vertical) / 120); $i++) {
                    [OrcaDesktopWin32]::mouse_event($MouseEvents.Wheel, 0, 0, ([int][Math]::Sign($vertical) * 120), [UIntPtr]::Zero)
                }
            } finally {
                Restore-OrcaCursorPosition $cursor
            }
            $fallbackReason = if ($null -ne $Operation.element) { "actionUnsupported" } else { $null }
            $action = [pscustomobject]@{ path = "synthetic"; actionName = "scroll"; fallbackReason = $fallbackReason }
        }
        "drag" {
            Assert-OrcaElementFound $fromElement $Operation.fromElement
            Assert-OrcaElementFound $toElement $Operation.toElement
            $from = $null
            $to = $null
            $dragButton = if ([string]::IsNullOrWhiteSpace([string]$Operation.mouse_button)) { "left" } else { ([string]$Operation.mouse_button).ToLowerInvariant() }
            if ($dragButton -notin @("left", "right", "middle")) { throw "unsupported mouse button: $($Operation.mouse_button)" }
            $dragSteps = if ($null -eq $Operation.drag_steps) { 0 } else { [int]$Operation.drag_steps }
            $dragDuration = if ($null -eq $Operation.drag_duration_ms) { 0.0 } else { [double]$Operation.drag_duration_ms }
            $dragModifiers = if ($null -eq $Operation.modifiers) { "" } else { [string]$Operation.modifiers }
            [void](Get-OrcaClickModifierVirtualKeys $dragModifiers)
            if ($validatePointsBeforeRaise) {
                $from = Get-OrcaPointerPoint $fromElement $Operation.fromElement $Operation.from_x $Operation.from_y "from_x" "from_y" $windowFrame
                $to = Get-OrcaPointerPoint $toElement $Operation.toElement $Operation.to_x $Operation.to_y "to_x" "to_y" $windowFrame
            }
            if (-not $restoreWindow) {
                if (-not [string]::IsNullOrWhiteSpace($dragModifiers)) {
                    throw "background_unavailable: a drag with modifiers needs the real keyboard, which would leave the background; nothing was sent. Ask the user before retrying with --restore-window."
                }
                if ($null -eq $from -or $null -eq $to) {
                    throw "background_unavailable: the target window is minimized, so the drag points cannot be resolved; nothing was sent. Ask the user before retrying with --restore-window."
                }
                # 默认后台路径：按住/移动/松开消息都发给起点控件，不激活窗口、不移动真实鼠标。
                $target = Get-OrcaBackgroundTargetWindow $fromElement $handle ([int]$process.Id) $from.x $from.y
                $cursorBeforeMessage = Get-OrcaCursorPosition
                Send-OrcaBackgroundDrag $target $from.x $from.y $to.x $to.y $dragButton $dragSteps $dragDuration
                $cursorAfterMessage = Get-OrcaCursorPosition
                $action = [pscustomobject]@{
                    path = "synthetic"
                    actionName = "drag"
                    fallbackReason = $null
                    verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_drag" }
                }
                $action | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
                    New-OrcaInputEvidence $foregroundBefore $cursorBeforeMessage $cursorAfterMessage
                )
                $forcedDelivery = "background"
                break
            }
            $windowFrame = Restore-OrcaPointerWindow $process $handle $root
            Assert-OrcaWindowReference $windowFrame $Operation.referenceWindowWidth $Operation.referenceWindowHeight
            $from = Get-OrcaPointerPoint $fromElement $Operation.fromElement $Operation.from_x $Operation.from_y "from_x" "from_y" $windowFrame
            $to = Get-OrcaPointerPoint $toElement $Operation.toElement $Operation.to_x $Operation.to_y "to_x" "to_y" $windowFrame
            $cursor = Get-OrcaCursorPosition
            try {
                Send-OrcaDrag $from $to $dragButton $dragSteps $dragDuration $dragModifiers
            } finally {
                Restore-OrcaCursorPosition $cursor
            }
            $action = [pscustomobject]@{
                path = "synthetic"
                actionName = "drag"
                fallbackReason = $null
                verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_drag" }
            }
            $forcedDelivery = "foreground"
        }
        "type_text" {
            $text = Get-OrcaRequiredString $Operation.text "text"
            if ($typesIntoElement) {
                $action = Invoke-OrcaElementTextInsertion $element $Operation.element $process $handle $root $Operation $text
            } else {
                Send-OrcaText $handle $text
                $action = [pscustomobject]@{ path = "synthetic"; actionName = "typeText"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_input" } }
            }
        }
        "select_text" {
            if ($null -eq $element) { throw "unknown element_index" }
            $verification = Invoke-OrcaSelectText $element ([int]$Operation.element.index) ([string]$Operation.text) ([string]$Operation.select_type)
            $action = [pscustomobject]@{ path = "accessibility"; actionName = "selectText"; fallbackReason = $null; verification = $verification }
        }
        "press_key" {
            $key = Get-OrcaRequiredString $Operation.key "key"
            if (-not $restoreWindow) {
                Send-OrcaBackgroundKey $handle $process $key $false
                $action = [pscustomobject]@{ path = "synthetic"; actionName = "postMessage"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "background_message" } }
                $forcedDelivery = "background"
            } else {
                Send-OrcaKey $handle $key
                $action = [pscustomobject]@{ path = "synthetic"; actionName = "pressKey"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_input" } }
                $forcedDelivery = "foreground"
            }
        }
        "hotkey" {
            $key = Get-OrcaRequiredString $Operation.key "key"
            if (-not $restoreWindow) {
                Send-OrcaBackgroundKey $handle $process $key $true
                $action = [pscustomobject]@{ path = "synthetic"; actionName = "postMessage"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "background_message" } }
                $forcedDelivery = "background"
            } else {
                Send-OrcaHotkey $handle $key
                $action = [pscustomobject]@{ path = "synthetic"; actionName = "hotkey"; fallbackReason = $null; verification = [pscustomobject]@{ state = "unverified"; reason = "synthetic_input" } }
                $forcedDelivery = "foreground"
            }
        }
        "paste_text" {
            $clipboard = Send-OrcaPasteText $handle (Get-OrcaRequiredString $Operation.text "text")
            # 剪贴板已恢复时只是未验证粘贴是否生效；未恢复或只恢复部分则必须让调用方看到。
            $fallbackReason = if ($clipboard.partial) { "clipboard_restore_partial" } else { $null }
            $verificationReason = if ($clipboard.partial) { "clipboard_restore_partial" } else { "clipboard_paste" }
            $action = [pscustomobject]@{
                path = "clipboard"
                actionName = "paste"
                fallbackReason = $fallbackReason
                verification = [pscustomobject]@{ state = "unverified"; reason = $verificationReason }
            }
        }
        "set_value" {
            $written = if ($null -ne $element) { Set-OrcaElementValue $element $process ([int]$Operation.element.index) ([string]$Operation.value) } else { $null }
            if ($null -eq $written) {
                throw "element value is not settable"
            }
            $action = [pscustomobject]@{ path = "accessibility"; actionName = "setValue"; fallbackReason = $null }
            if ($null -ne $written.verification) {
                $action | Add-Member -NotePropertyName verification -NotePropertyValue $written.verification
            }
        }
        default {
            throw "unsupported tool: $($Operation.tool)"
        }
    }
    # Why: an app can activate itself and hand the foreground back during the observe, so sample before it too.
    $patternTookForeground = $action.path -eq "accessibility" -and (Test-OrcaTargetTookForeground $foregroundBefore $process)

    $snapshot = $null
    if ($observe -eq "none") {
        # 不读界面时只做一次轻量存活检查，避免动作后卡死的窗口被当作成功。
        if ([OrcaDesktopWin32]::IsWindow($handle) -and [OrcaDesktopWin32]::IsWindowHung($handle, $WindowResponseTimeoutMilliseconds)) {
            throw "window_not_responding: $(Get-OrcaAppName $process) stopped responding after the action was sent; the action may already have been delivered"
        }
    } else {
        try {
            try {
                # Why: the observe reads the process and window the input went to, even if the action retitled it.
                $snapshot = New-OrcaSnapshot "pid:$($process.Id)" $screenshotRequest ([int64]$handle) $null
            } catch {
                if ($_.Exception.Message -like "window_not_responding:*") { throw }
                # Why: only a target window the action closed may hand the observe to the app's main window.
                if ([OrcaDesktopWin32]::IsTargetWindow($handle, [int]$process.Id)) { throw }
                if ($null -eq $action.verification) {
                    $action | Add-Member -NotePropertyName verification -NotePropertyValue ([pscustomobject]@{ state = "unverified"; reason = "window_changed" })
                }
                $snapshot = New-OrcaSnapshot "pid:$($process.Id)" $screenshotRequest $null $null
            }
        } catch {
            # Why: the input was already sent, so the pre-action "nothing was sent" wording would invite a duplicate retry.
            if ($_.Exception.Message -like "window_not_responding:*") {
                throw "window_not_responding: $(Get-OrcaAppName $process) stopped responding after the action was sent; the action may already have been delivered"
            }
            throw
        }
    }
    # Why: an app can activate itself in response. WPF and others activate their own window for UIA patterns,
    # sometimes after the call returns, so those are measured again once the observe above has given them time.
    # 后台消息路径默认报告 background；如果目标自己抢到前台，仍如实报告 foreground。
    $tookForeground = Test-OrcaTargetTookForeground $foregroundBefore $process
    $delivery = if ($null -ne $forcedDelivery) {
        if ($forcedDelivery -eq "background" -and -not $tookForeground) { "background" } else { "foreground" }
    } elseif ($action.path -eq "accessibility" -and -not $patternTookForeground -and -not $tookForeground) {
        "background"
    } else {
        "foreground"
    }
    $action | Add-Member -NotePropertyName delivery -NotePropertyValue $delivery
    # 后台动作都带前后台/鼠标证据；消息路径已提供更紧邻的采样，不覆盖。
    if ($delivery -eq "background" -and $null -eq $action.backgroundEvidence) {
        $action | Add-Member -NotePropertyName backgroundEvidence -NotePropertyValue (
            New-OrcaInputEvidence $foregroundBefore $cursorBeforeAction (Get-OrcaCursorPosition)
        )
    }
    if ($observe -eq "none") {
        return [pscustomobject]@{ ok = $true; action = $action }
    }
    [pscustomobject]@{ ok = $true; action = $action; snapshot = $snapshot }
}

function Invoke-OrcaServeLoop {
    # Announce readiness after Add-Type and before reading: absence proves no request ran and permits safe replay.
    # A missing response cannot prove that; replay could duplicate input.
    [Console]::Out.WriteLine('{"ready":true}')
    [Console]::Out.Flush()
    # NDJSON request/response lines may exceed 1 MiB with screenshots; console line IO is memory-bounded.
    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $requestId = $null
        try {
            $operation = $line | ConvertFrom-Json
            $requestId = $operation.requestId
            $response = Invoke-OrcaOperation $operation
        } catch {
            $response = [pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message }
            # ConvertFrom-Json can fail before reading id; recover it from raw input so the error reaches its request
            # instead of tripping desync cleanup/cooldown and hiding the parse failure.
            if ($null -eq $requestId -and $line -match '"requestId"\s*:\s*(\d+)') {
                $requestId = [long]$Matches[1]
            }
        }
        # Echo id to bind the response; unmatched replies indicate stream desynchronization.
        if ($null -ne $requestId) {
            $response | Add-Member -NotePropertyName requestId -NotePropertyValue $requestId -Force
        }
        [Console]::Out.WriteLine((ConvertTo-Json $response -Depth 100 -Compress))
        [Console]::Out.Flush()
    }
}

if ($Serve) {
    Invoke-OrcaServeLoop
} elseif ([string]::IsNullOrWhiteSpace($OperationPath)) {
    Write-OrcaJson ([pscustomobject]@{ ok = $false; error = "runtime.ps1 requires an operation path or -Serve" })
} else {
    try {
        $operation = Read-OrcaOperation $OperationPath
        Write-OrcaJson (Invoke-OrcaOperation $operation)
    } catch {
        Write-OrcaJson ([pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message })
    }
}
