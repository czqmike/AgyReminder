using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;
using Microsoft.Win32;

namespace TaskbarReminder.Native
{
    internal enum TBPFLAG
    {
        TBPF_NOPROGRESS = 0,
        TBPF_INDETERMINATE = 0x1,
        TBPF_NORMAL = 0x2,
        TBPF_ERROR = 0x4,
        TBPF_PAUSED = 0x8
    }

    [ComImport]
    [Guid("C43DC798-95D1-4BEA-9030-BB99E2983A1A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ITaskbarList4
    {
        [PreserveSig] int HrInit();
        void AddTab(IntPtr hwnd);
        void DeleteTab(IntPtr hwnd);
        void ActivateTab(IntPtr hwnd);
        void SetActiveAlt(IntPtr hwnd);
        void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
        void SetProgressValue(IntPtr hwnd, ulong completed, ulong total);
        void SetProgressState(IntPtr hwnd, TBPFLAG flags);
        void RegisterTab(IntPtr tab, IntPtr mdi);
        void UnregisterTab(IntPtr tab);
        void SetTabOrder(IntPtr tab, IntPtr insertBefore);
        void SetTabActive(IntPtr tab, IntPtr mdi, uint reserved);
        void ThumbBarAddButtons(IntPtr hwnd, uint buttonCount, IntPtr buttons);
        void ThumbBarUpdateButtons(IntPtr hwnd, uint buttonCount, IntPtr buttons);
        void ThumbBarSetImageList(IntPtr hwnd, IntPtr imageList);
        void SetOverlayIcon(IntPtr hwnd, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string description);
        void SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string tooltip);
        void SetThumbnailClip(IntPtr hwnd, IntPtr clip);
        void SetTabProperties(IntPtr tab, uint flags);
    }

    [ComImport]
    [Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    internal class TaskbarList
    {
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;

        public int Width { get { return Right - Left; } }
        public int Height { get { return Bottom - Top; } }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct POINT
    {
        public int X;
        public int Y;
        public POINT(int x, int y) { X = x; Y = y; }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct SIZE
    {
        public int Width;
        public int Height;
        public SIZE(int w, int h) { Width = w; Height = h; }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    internal struct BLENDFUNCTION
    {
        public byte BlendOp;
        public byte BlendFlags;
        public byte SourceConstantAlpha;
        public byte AlphaFormat;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    internal struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct TRACKMOUSEEVENT
    {
        public uint cbSize;
        public uint dwFlags;
        public IntPtr hwndTrack;
        public uint dwHoverTime;
    }

    internal static class NativeMethods
    {
        public const int WS_POPUP = unchecked((int)0x80000000);
        public const int WS_EX_TOPMOST = 0x00000008;
        public const int WS_EX_TRANSPARENT = 0x00000020;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
        public const int WS_EX_LAYERED = 0x00080000;
        public const int WS_EX_NOACTIVATE = 0x08000000;

        public const int WM_SETCURSOR = 0x0020;
        public const int WM_MOUSEACTIVATE = 0x0021;
        public const int WM_NCHITTEST = 0x0084;
        public const int WM_MOUSEMOVE = 0x0200;
        public const int WM_LBUTTONDOWN = 0x0201;
        public const int WM_LBUTTONUP = 0x0202;
        public const int WM_MOUSELEAVE = 0x02A3;

        public const int HTTRANSPARENT = -1;
        public const int HTCLIENT = 1;
        public const int MA_NOACTIVATE = 3;

        public const uint TME_LEAVE = 0x00000002;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOZORDER = 0x0004;
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const uint SWP_HIDEWINDOW = 0x0080;
        public const uint SWP_NOSENDCHANGING = 0x0400;

        public const uint GW_HWNDPREV = 3;
        public const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
        public const uint EVENT_SYSTEM_CAPTURESTART = 0x0008;
        public const uint EVENT_SYSTEM_CAPTUREEND = 0x0009;
        public const uint EVENT_SYSTEM_SWITCHSTART = 0x0014;
        public const uint EVENT_SYSTEM_SWITCHEND = 0x0015;
        public const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
        public const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
        public const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        public const uint WINEVENT_SKIPOWNPROCESS = 0x0002;

        public const uint ULW_ALPHA = 0x00000002;
        public const byte AC_SRC_OVER = 0x00;
        public const byte AC_SRC_ALPHA = 0x01;
        public const uint MONITOR_DEFAULTTONEAREST = 2;

        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        public delegate void WinEventDelegate(
            IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
            int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

        [DllImport("user32.dll")]
        public static extern IntPtr SetWinEventHook(
            uint eventMin, uint eventMax, IntPtr hmodWinEventProc,
            WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UnhookWinEvent(IntPtr hWinEventHook);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern uint GetDpiForWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("dwmapi.dll")]
        public static extern int DwmGetWindowAttribute(
            IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT lpEventTrack);

        [DllImport("user32.dll")]
        public static extern IntPtr SetCursor(IntPtr hCursor);

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetWindowPos(
            IntPtr hWnd, IntPtr hWndInsertAfter,
            int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UpdateLayeredWindow(
            IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
            IntPtr hdcSrc, ref POINT pptSrc, int crKey,
            ref BLENDFUNCTION pblend, uint dwFlags);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr CreateCompatibleDC(IntPtr hDC);

        [DllImport("gdi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);

        [DllImport("gdi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DeleteObject(IntPtr hObject);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint PrivateExtractIcons(
            string szFileName, int nIconIndex, int cxIcon, int cyIcon,
            IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);

        public const uint TOKEN_QUERY = 0x0008;
        public const int TokenUIAccess = 26;
        public const uint MSGFLT_ADD = 1;
        public const uint WM_TRAYMOUSEMESSAGE = 0x0800;

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetTokenInformation(
            IntPtr TokenHandle, int TokenInformationClass,
            out uint TokenInformation, uint TokenInformationLength, out uint ReturnLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool CloseHandle(IntPtr hObject);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ChangeWindowMessageFilterEx(
            IntPtr hWnd, uint msg, uint action, IntPtr changeInfo);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint RegisterWindowMessage(string lpString);

        public static bool HasUiAccessToken()
        {
            IntPtr token = IntPtr.Zero;
            try
            {
                if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out token))
                {
                    return false;
                }
                uint uiAccess = 0;
                uint returned = 0;
                if (GetTokenInformation(token, TokenUIAccess, out uiAccess, sizeof(uint), out returned))
                {
                    return uiAccess != 0;
                }
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (token != IntPtr.Zero) CloseHandle(token);
            }
        }

        public static bool AllowMessageForWindow(IntPtr hwnd, uint msg)
        {
            if (hwnd == IntPtr.Zero || msg == 0) return false;
            try
            {
                return ChangeWindowMessageFilterEx(hwnd, msg, MSGFLT_ADD, IntPtr.Zero);
            }
            catch
            {
                return false;
            }
        }

        public static bool AllowTrayMessagesForNotifyIcon(NotifyIcon trayIcon, uint taskbarCreatedMsg)
        {
            IntPtr trayHwnd = IntPtr.Zero;
            try
            {
                if (trayIcon != null)
                {
                    FieldInfo field = typeof(NotifyIcon).GetField("window", BindingFlags.Instance | BindingFlags.NonPublic);
                    if (field != null)
                    {
                        NativeWindow nw = field.GetValue(trayIcon) as NativeWindow;
                        if (nw != null)
                        {
                            trayHwnd = nw.Handle;
                        }
                    }
                }
            }
            catch { }

            if (trayHwnd == IntPtr.Zero)
            {
                return false;
            }

            bool ok = AllowMessageForWindow(trayHwnd, WM_TRAYMOUSEMESSAGE);
            if (taskbarCreatedMsg != 0)
            {
                AllowMessageForWindow(trayHwnd, taskbarCreatedMsg);
            }
            return ok;
        }

        public static bool GetVisibleWindowRect(IntPtr hwnd, out RECT rect)
        {
            try
            {
                if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) == 0 &&
                    rect.Width > 0 && rect.Height > 0)
                {
                    return true;
                }
            }
            catch { }
            return GetWindowRect(hwnd, out rect);
        }

        public static double GetWindowDpiScale(IntPtr hwnd)
        {
            try
            {
                uint dpi = GetDpiForWindow(hwnd);
                if (dpi >= 72 && dpi <= 480)
                {
                    return dpi / 96.0;
                }
            }
            catch { }
            return 1.25;
        }

        public static bool IsWindowAbove(IntPtr upperHwnd, IntPtr lowerHwnd)
        {
            if (upperHwnd == IntPtr.Zero || lowerHwnd == IntPtr.Zero || upperHwnd == lowerHwnd)
            {
                return false;
            }
            IntPtr cur = GetWindow(lowerHwnd, GW_HWNDPREV);
            int guard = 0;
            while (cur != IntPtr.Zero && guard < 256)
            {
                if (cur == upperHwnd)
                {
                    return true;
                }
                cur = GetWindow(cur, GW_HWNDPREV);
                guard++;
            }
            return false;
        }
    }

    internal sealed class AgyWindowInfo
    {
        public IntPtr Handle;
        public int ProcessId;
        public string Title;
    }

    internal sealed class ButtonPlacement
    {
        public IntPtr TrayHandle;
        public int Left;
        public int Top;
        public int Width;
        public int Height;
        public bool CoveredByFullscreen;
    }

    internal static class UiText
    {
        private static readonly bool IsZh =
            CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);

        public static string PillClearLabel { get { return IsZh ? "清除" : "Clear"; } }
        public static string MenuClear(int count)
        {
            if (IsZh) return count > 0 ? ("一键清除提醒 (" + count + ")") : "暂无未读提醒";
            return count > 0 ? ("Clear Unread (" + count + ")") : "No Unread Reminders";
        }
        public static string MenuTest { get { return IsZh ? "测试角标 (+1)" : "Test Badge (+1)"; } }
        public static string MenuStyle { get { return IsZh ? "角标样式" : "Badge Style"; } }
        public static string MenuMode { get { return IsZh ? "显示位置" : "Badge Position"; } }
        public static string MenuClearMode { get { return IsZh ? "自动清零" : "Auto-Clear"; } }
        public static string MenuFloatingPill { get { return IsZh ? "窗口悬浮清除按钮" : "Window Clear Pill"; } }
        public static string MenuPillCorner { get { return IsZh ? "悬浮按钮位置" : "Pill Corner"; } }
        public static string ModeTopRight { get { return IsZh ? "右上角悬浮角标" : "Top-Right Overlay"; } }
        public static string ModeNative { get { return IsZh ? "原生任务栏角标 (右下角)" : "Native SetOverlayIcon"; } }
        public static string ClearPerConvo { get { return IsZh ? "按会话自动清零" : "Per Conversation"; } }
        public static string ClearOnFocus { get { return IsZh ? "聚焦窗口即全清" : "On Window Focus"; } }
        public static string CornerBottomRight { get { return IsZh ? "右下角" : "Bottom-Right"; } }
        public static string CornerTopRight { get { return IsZh ? "右上角 (标题栏下)" : "Top-Right"; } }
        public static string CornerBottomLeft { get { return IsZh ? "左下角" : "Bottom-Left"; } }
        public static string TrayTooltip(int count)
        {
            if (IsZh)
            {
                return count > 0
                    ? ("AgyReminder: " + count + " 条未读（左键单击一键清除）")
                    : "AgyReminder: 无未读提醒";
            }
            return count > 0
                ? ("AgyReminder: " + count + " unread (Click to clear)")
                : "AgyReminder: No unread reminders";
        }
    }

    internal static class BadgeRenderer
    {
        public static string FormatLabel(int count, int maxCount)
        {
            if (count <= 0) return "";
            return count > maxCount ? (maxCount.ToString() + "+") : count.ToString();
        }

        public static bool IsLightTaskbar()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", false))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("SystemUsesLightTheme");
                        if (val != null)
                        {
                            return Convert.ToInt32(val) != 0;
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        public static Color ParseHexColor(string hex, Color fallback)
        {
            if (string.IsNullOrEmpty(hex)) return fallback;
            string s = hex.Trim();
            if (s.StartsWith("#")) s = s.Substring(1);
            if (s.Length != 6) return fallback;
            try
            {
                int r = Convert.ToInt32(s.Substring(0, 2), 16);
                int g = Convert.ToInt32(s.Substring(2, 2), 16);
                int b = Convert.ToInt32(s.Substring(4, 2), 16);
                return Color.FromArgb(255, r, g, b);
            }
            catch
            {
                return fallback;
            }
        }

        private static Color AdjustBrightness(Color c, float delta)
        {
            int r = ClampByte((int)Math.Round(c.R + delta * 255f));
            int g = ClampByte((int)Math.Round(c.G + delta * 255f));
            int b = ClampByte((int)Math.Round(c.B + delta * 255f));
            return Color.FromArgb(c.A, r, g, b);
        }

        private static int ClampByte(int v)
        {
            if (v < 0) return 0;
            if (v > 255) return 255;
            return v;
        }

        public static System.Drawing.Point ComputeBadgeTopLeft(
            int btnLeft, int btnTop, int btnWidth, int btnHeight,
            int bmpWidth, int bmpHeight)
        {
            double iconSize = btnHeight * 0.50;
            double iconCenterX = btnLeft + btnWidth * 0.50;
            double iconCenterY = btnTop + btnHeight * 0.48;

            double targetCenterX = iconCenterX + iconSize * 0.44;
            double targetCenterY = iconCenterY - iconSize * 0.41;

            int x = (int)Math.Round(targetCenterX - bmpWidth * 0.50);
            int y = (int)Math.Round(targetCenterY - bmpHeight * 0.50);

            int minX = btnLeft + 2;
            int maxX = btnLeft + btnWidth - bmpWidth - 1;
            if (maxX >= minX)
            {
                if (x > maxX) x = maxX;
                if (x < minX) x = minX;
            }

            int minY = btnTop + 2;
            if (y < minY) y = minY;

            return new System.Drawing.Point(x, y);
        }

        public static int ComputeBadgeHeight(int btnHeight)
        {
            double iconSize = btnHeight * 0.50;
            int h = (int)Math.Round(iconSize * 0.57);
            if (h < 15) h = 15;
            if (h > 24) h = 24;
            return h;
        }

        public static Bitmap RenderLayeredBadge(
            string label, int badgeHeight, Color baseColor, string style, bool lightTaskbar, float opacity)
        {
            int h = Math.Max(14, Math.Min(28, badgeHeight));
            int w = label.Length == 1
                ? h
                : (label.Length == 2 ? (int)Math.Round(h * 1.28) : (int)Math.Round(h * 1.56));

            bool useCutoutRing = (style == "fluent" || style == "accent");
            bool useClassicWhiteRing = (style == "classic");
            int margin = 2;
            int outW = w + margin * 2;
            int outH = h + margin * 2;

            const int ss = 4;
            using (Bitmap hi = new Bitmap(outW * ss, outH * ss, PixelFormat.Format32bppPArgb))
            {
                using (Graphics g = Graphics.FromImage(hi))
                {
                    g.Clear(Color.Transparent);
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                    float pad = margin * ss;
                    float pw = w * ss;
                    float ph = h * ss;
                    RectangleF pillRect = new RectangleF(pad, pad, pw, ph);

                    bool isGlassAccent = (style == "accent");

                    if (isGlassAccent)
                    {
                        DrawExteriorGlassShadow(g, pillRect, ss, lightTaskbar);
                        DrawCodexGlassPill(g, pillRect, ss, lightTaskbar, opacity, false);
                    }
                    else
                    {
                        RectangleF shadowRect = new RectangleF(pad, pad + 0.7f * ss, pw, ph);
                        using (GraphicsPath shadowPath = CreatePillPath(shadowRect))
                        using (Brush shadowBrush = new SolidBrush(Color.FromArgb(lightTaskbar ? 42 : 78, 0, 0, 0)))
                        {
                            g.FillPath(shadowBrush, shadowPath);
                        }

                        if (useCutoutRing)
                        {
                            float haloExpand = 1.15f * ss;
                            RectangleF haloRect = new RectangleF(
                                pad - haloExpand,
                                pad - haloExpand,
                                pw + haloExpand * 2f,
                                ph + haloExpand * 2f);
                            Color haloColor = lightTaskbar
                                ? Color.FromArgb(232, 240, 244, 248)
                                : Color.FromArgb(212, 34, 34, 38);
                            using (GraphicsPath haloPath = CreatePillPath(haloRect))
                            using (Brush haloBrush = new SolidBrush(haloColor))
                            {
                                g.FillPath(haloBrush, haloPath);
                            }
                        }

                        Color topColor;
                        Color bottomColor;
                        if (style == "minimal")
                        {
                            topColor = baseColor;
                            bottomColor = baseColor;
                        }
                        else if (style == "classic")
                        {
                            topColor = baseColor;
                            bottomColor = AdjustBrightness(baseColor, -0.05f);
                        }
                        else
                        {
                            topColor = AdjustBrightness(baseColor, 0.05f);
                            bottomColor = AdjustBrightness(baseColor, -0.09f);
                        }

                        using (GraphicsPath pillPath = CreatePillPath(pillRect))
                        using (LinearGradientBrush fill = new LinearGradientBrush(
                            pillRect, topColor, bottomColor, LinearGradientMode.Vertical))
                        {
                            g.FillPath(fill, pillPath);

                            if (useClassicWhiteRing)
                            {
                                using (Pen ring = new Pen(Color.FromArgb(235, 248, 248, 250), 1.0f * ss))
                                {
                                    g.DrawPath(ring, pillPath);
                                }
                            }
                            else if (style == "fluent")
                            {
                                using (Pen sheen = new Pen(Color.FromArgb(30, 255, 255, 255), 0.7f * ss))
                                {
                                    RectangleF inner = RectangleF.Inflate(pillRect, -0.45f * ss, -0.45f * ss);
                                    using (GraphicsPath innerPath = CreatePillPath(inner))
                                    {
                                        g.DrawPath(sheen, innerPath);
                                    }
                                }
                            }
                        }
                    }

                    DrawCenteredGlyph(g, label, pillRect, h * ss, isGlassAccent);
                }

                return DownsamplePremultiplied(hi, outW, outH);
            }
        }

        public static Bitmap RenderClearPill(
            string countLabel, double dpiScale, float opacity, bool hovered, bool lightTheme)
        {
            double s = Math.Max(1.0, Math.Min(2.5, dpiScale));
            int pillH = (int)Math.Round(28 * s);
            string clearWord = UiText.PillClearLabel;
            int countChipW = countLabel.Length <= 1
                ? (int)Math.Round(18 * s)
                : (countLabel.Length == 2 ? (int)Math.Round(23 * s) : (int)Math.Round(29 * s));
            int textEstW = (int)Math.Round((clearWord.Length <= 2 ? 28 : 34) * s);
            int closeW = (int)Math.Round(16 * s);
            int padX = (int)Math.Round(8 * s);
            int gap = (int)Math.Round(6 * s);
            int pillW = padX + countChipW + gap + textEstW + gap + closeW + padX;

            int margin = (int)Math.Round(3 * s);
            int outW = pillW + margin * 2;
            int outH = pillH + margin * 2;

            const int ss = 4;
            using (Bitmap hi = new Bitmap(outW * ss, outH * ss, PixelFormat.Format32bppPArgb))
            {
                using (Graphics g = Graphics.FromImage(hi))
                {
                    g.Clear(Color.Transparent);
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                    float pad = margin * ss;
                    RectangleF pillRect = new RectangleF(pad, pad, pillW * ss, pillH * ss);

                    // Exterior ambient shadow
                    DrawExteriorGlassShadow(g, pillRect, ss, lightTheme);

                    // Frosted dark-blue liquid glass pill surface
                    float pillOp = hovered ? Math.Min(0.95f, opacity + 0.24f) : Math.Min(0.88f, opacity + 0.14f);
                    DrawCodexGlassPill(g, pillRect, ss, lightTheme, pillOp, hovered);

                    // Left: crisp luminous count chip
                    float chipH = 18f * (float)s * ss;
                    float chipW = countChipW * ss;
                    float chipX = pillRect.X + 6f * (float)s * ss;
                    float chipY = pillRect.Y + (pillRect.Height - chipH) * 0.5f;
                    RectangleF chipRect = new RectangleF(chipX, chipY, chipW, chipH);
                    using (GraphicsPath chipPath = CreatePillPath(chipRect))
                    using (LinearGradientBrush chipBg = new LinearGradientBrush(
                        chipRect,
                        Color.FromArgb(hovered ? 235 : 210, 118, 186, 255),
                        Color.FromArgb(hovered ? 245 : 225, 42, 122, 245),
                        70f))
                    {
                        g.FillPath(chipBg, chipPath);
                        using (Pen chipRim = new Pen(Color.FromArgb(145, 255, 255, 255), 0.7f * ss))
                        {
                            g.DrawPath(chipRim, chipPath);
                        }
                    }
                    DrawCenteredGlyph(g, countLabel, chipRect, chipH, true);

                    // Middle: concise "清除" / "Clear" label
                    float labelX = chipRect.Right + 5f * (float)s * ss;
                    float closeCenterX = pillRect.Right - 13f * (float)s * ss;
                    float labelW = Math.Max(10f, (closeCenterX - 9f * (float)s * ss) - labelX);
                    RectangleF labelRect = new RectangleF(labelX, pillRect.Y, labelW, pillRect.Height);
                    DrawCenteredLabel(g, clearWord, labelRect, 12.2f * (float)s * ss);

                    // Right: crisp vector X icon
                    float xRadius = 3.6f * (float)s * ss;
                    float cy = pillRect.Y + pillRect.Height * 0.5f;
                    using (Pen xPen = new Pen(
                        Color.FromArgb(hovered ? 255 : 220, 255, 255, 255),
                        1.45f * (float)s * ss))
                    {
                        xPen.StartCap = LineCap.Round;
                        xPen.EndCap = LineCap.Round;
                        g.DrawLine(xPen, closeCenterX - xRadius, cy - xRadius, closeCenterX + xRadius, cy + xRadius);
                        g.DrawLine(xPen, closeCenterX + xRadius, cy - xRadius, closeCenterX - xRadius, cy + xRadius);
                    }
                }

                return DownsamplePremultiplied(hi, outW, outH);
            }
        }

        public static Icon CreateTrayIcon(int count, int maxCount, Color baseColor, string style, float opacity)
        {
            using (Bitmap bmp = RenderTrayBitmap(count, maxCount, baseColor, style, opacity))
            {
                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (Icon temp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)temp.Clone();
                    }
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        public static Bitmap RenderTrayBitmap(int count, int maxCount, Color baseColor, string style, float opacity)
        {
            if (count > 0)
            {
                string label = FormatLabel(count, maxCount);
                using (Bitmap badge = RenderLayeredBadge(label, 28, baseColor, style, false, Math.Max(0.72f, opacity)))
                {
                    Bitmap sq = new Bitmap(32, 32, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(sq))
                    {
                        g.Clear(Color.Transparent);
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.SmoothingMode = SmoothingMode.HighQuality;
                        float scale = Math.Min(32f / badge.Width, 32f / badge.Height);
                        float dw = badge.Width * scale;
                        float dh = badge.Height * scale;
                        g.DrawImage(badge, (32f - dw) * 0.5f, (32f - dh) * 0.5f, dw, dh);
                    }
                    return sq;
                }
            }

            // Idle tray icon: sleek translucent glass blue ring + clean white Antigravity arch
            const int ss = 4;
            using (Bitmap hi = new Bitmap(32 * ss, 32 * ss, PixelFormat.Format32bppPArgb))
            {
                using (Graphics g = Graphics.FromImage(hi))
                {
                    g.Clear(Color.Transparent);
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.CompositingQuality = CompositingQuality.HighQuality;

                    RectangleF rect = new RectangleF(2f * ss, 2f * ss, 28f * ss, 28f * ss);
                    DrawCodexGlassPill(g, rect, ss, false, 0.58f, false);

                    // Clean minimal arch mark in center
                    using (GraphicsPath arch = new GraphicsPath())
                    {
                        arch.AddBezier(
                            new PointF(9.5f * ss, 22.5f * ss),
                            new PointF(12.2f * ss, 16.5f * ss),
                            new PointF(13.8f * ss, 9.5f * ss),
                            new PointF(16.0f * ss, 9.5f * ss));
                        arch.AddBezier(
                            new PointF(16.0f * ss, 9.5f * ss),
                            new PointF(18.2f * ss, 9.5f * ss),
                            new PointF(19.8f * ss, 16.5f * ss),
                            new PointF(22.5f * ss, 22.5f * ss));
                        arch.AddBezier(
                            new PointF(22.5f * ss, 22.5f * ss),
                            new PointF(20.0f * ss, 22.5f * ss),
                            new PointF(18.8f * ss, 18.8f * ss),
                            new PointF(16.0f * ss, 18.8f * ss));
                        arch.AddBezier(
                            new PointF(16.0f * ss, 18.8f * ss),
                            new PointF(13.2f * ss, 18.8f * ss),
                            new PointF(12.0f * ss, 22.5f * ss),
                            new PointF(9.5f * ss, 22.5f * ss));
                        arch.CloseFigure();
                        using (Brush white = new SolidBrush(Color.FromArgb(240, 255, 255, 255)))
                        {
                            g.FillPath(white, arch);
                        }
                    }
                }
                return DownsamplePremultiplied(hi, 32, 32);
            }
        }

        private static void DrawExteriorGlassShadow(Graphics g, RectangleF pillRect, int ss, bool lightTheme)
        {
            RectangleF shadowRect = new RectangleF(pillRect.X, pillRect.Y + 0.7f * ss, pillRect.Width, pillRect.Height);
            using (GraphicsPath shadowPath = CreatePillPath(shadowRect))
            using (GraphicsPath pillMask = CreatePillPath(pillRect))
            using (Region clipOutside = new Region(shadowPath))
            {
                clipOutside.Exclude(pillMask);
                GraphicsState savedShadow = g.Save();
                try
                {
                    g.SetClip(clipOutside, CombineMode.Intersect);
                    using (Brush shadowBrush = new SolidBrush(Color.FromArgb(lightTheme ? 40 : 72, 8, 28, 68)))
                    {
                        g.FillPath(shadowBrush, shadowPath);
                    }
                }
                finally
                {
                    g.Restore(savedShadow);
                }
            }
        }

        private static void DrawCodexGlassPill(
            Graphics g, RectangleF pillRect, int ss, bool lightTheme, float opacity, bool hovered)
        {
            float op = lightTheme ? Math.Min(1.0f, opacity + 0.12f) : opacity;
            int aTop = ClampByte((int)Math.Round(255f * op * 0.92f));
            int aMid = ClampByte((int)Math.Round(255f * op * 0.80f));
            int aBot = ClampByte((int)Math.Round(255f * op * 0.98f));

            using (GraphicsPath pillPath = CreatePillPath(pillRect))
            {
                using (LinearGradientBrush glassBody = new LinearGradientBrush(
                    pillRect,
                    Color.FromArgb(aTop, hovered ? 164 : 148, hovered ? 216 : 208, 255),
                    Color.FromArgb(aBot, hovered ? 76 : 56, hovered ? 152 : 136, 250),
                    75f))
                {
                    ColorBlend cb = new ColorBlend(3);
                    cb.Positions = new float[] { 0.0f, 0.48f, 1.0f };
                    cb.Colors = new Color[]
                    {
                        Color.FromArgb(aTop, hovered ? 164 : 148, hovered ? 216 : 208, 255),
                        Color.FromArgb(aMid, hovered ? 108 : 92, hovered ? 180 : 168, 255),
                        Color.FromArgb(aBot, hovered ? 76 : 56, hovered ? 152 : 136, 250)
                    };
                    glassBody.InterpolationColors = cb;
                    g.FillPath(glassBody, pillPath);
                }

                GraphicsState saved = g.Save();
                try
                {
                    g.SetClip(pillPath, CombineMode.Intersect);

                    // Top-left radial frosted specular mist (25% 0%)
                    RectangleF mistRect = new RectangleF(
                        pillRect.X - pillRect.Width * 0.18f,
                        pillRect.Y - pillRect.Height * 0.35f,
                        pillRect.Width * 0.95f,
                        pillRect.Height * 0.85f);
                    using (GraphicsPath mistPath = new GraphicsPath())
                    {
                        mistPath.AddEllipse(mistRect);
                        using (PathGradientBrush mistBrush = new PathGradientBrush(mistPath))
                        {
                            mistBrush.CenterPoint = new PointF(
                                pillRect.X + pillRect.Width * 0.28f,
                                pillRect.Y + pillRect.Height * 0.08f);
                            mistBrush.CenterColor = Color.FromArgb(hovered ? 116 : 92, 255, 255, 255);
                            mistBrush.SurroundColors = new Color[] { Color.FromArgb(0, 255, 255, 255) };
                            g.FillPath(mistBrush, mistPath);
                        }
                    }

                    // 115deg diagonal crystal reflection sweep
                    using (LinearGradientBrush sweep = new LinearGradientBrush(
                        pillRect, Color.Transparent, Color.Transparent, 25f))
                    {
                        ColorBlend sb = new ColorBlend(5);
                        sb.Positions = new float[] { 0.0f, 0.22f, 0.42f, 0.68f, 1.0f };
                        sb.Colors = new Color[]
                        {
                            Color.FromArgb(0, 255, 255, 255),
                            Color.FromArgb(0, 255, 255, 255),
                            Color.FromArgb(hovered ? 64 : 46, 255, 255, 255),
                            Color.FromArgb(0, 255, 255, 255),
                            Color.FromArgb(0, 255, 255, 255)
                        };
                        sweep.InterpolationColors = sb;
                        g.FillPath(sweep, pillPath);
                    }

                    // Bottom sky-cyan bounce glow
                    RectangleF bounceRect = new RectangleF(
                        pillRect.X + pillRect.Width * 0.08f,
                        pillRect.Y + pillRect.Height * 0.58f,
                        pillRect.Width * 0.84f,
                        pillRect.Height * 0.48f);
                    using (GraphicsPath bouncePath = new GraphicsPath())
                    {
                        bouncePath.AddEllipse(bounceRect);
                        using (LinearGradientBrush bounceBrush = new LinearGradientBrush(
                            new PointF(pillRect.X, pillRect.Y + pillRect.Height * 0.60f),
                            new PointF(pillRect.X, pillRect.Bottom),
                            Color.FromArgb(0, 180, 232, 255),
                            Color.FromArgb(hovered ? 92 : 72, 186, 236, 255)))
                        {
                            g.FillPath(bounceBrush, bouncePath);
                        }
                    }
                }
                finally
                {
                    g.Restore(saved);
                }

                // 145deg asymmetric Fresnel glass rim border
                RectangleF rimRect = RectangleF.Inflate(pillRect, -0.45f * ss, -0.45f * ss);
                using (GraphicsPath rimPath = CreatePillPath(rimRect))
                using (LinearGradientBrush rimGrad = new LinearGradientBrush(
                    pillRect,
                    Color.FromArgb(hovered ? 235 : 205, 255, 255, 255),
                    Color.FromArgb(152, 240, 248, 255),
                    55f))
                {
                    ColorBlend rimBlend = new ColorBlend(4);
                    rimBlend.Positions = new float[] { 0.0f, 0.34f, 0.62f, 1.0f };
                    rimBlend.Colors = new Color[]
                    {
                        Color.FromArgb(hovered ? 235 : 205, 255, 255, 255),
                        Color.FromArgb(hovered ? 72 : 48, 255, 255, 255),
                        Color.FromArgb(hovered ? 148 : 118, 130, 200, 255),
                        Color.FromArgb(hovered ? 185 : 152, 240, 248, 255)
                    };
                    rimGrad.InterpolationColors = rimBlend;
                    using (Pen rimPen = new Pen(rimGrad, 0.9f * ss))
                    {
                        g.DrawPath(rimPen, rimPath);
                    }
                }
            }
        }

        private static Bitmap DownsamplePremultiplied(Bitmap hi, int outW, int outH)
        {
            Bitmap output = new Bitmap(outW, outH, PixelFormat.Format32bppPArgb);
            using (Graphics gOut = Graphics.FromImage(output))
            {
                gOut.Clear(Color.Transparent);
                gOut.InterpolationMode = InterpolationMode.HighQualityBicubic;
                gOut.SmoothingMode = SmoothingMode.HighQuality;
                gOut.PixelOffsetMode = PixelOffsetMode.HighQuality;
                gOut.CompositingQuality = CompositingQuality.HighQuality;
                gOut.DrawImage(hi, new Rectangle(0, 0, outW, outH), new Rectangle(0, 0, hi.Width, hi.Height), GraphicsUnit.Pixel);
            }
            return output;
        }

        private static void DrawCenteredGlyph(Graphics g, string label, RectangleF pillRect, float scaledHeight, bool subtleTextShadow)
        {
            float emRatio = label.Length == 1 ? 0.72f : (label.Length == 2 ? 0.63f : 0.52f);
            float emSize = scaledHeight * emRatio;

            using (FontFamily family = PickFontFamily(false))
            using (GraphicsPath textPath = new GraphicsPath())
            using (StringFormat fmt = new StringFormat(StringFormat.GenericTypographic))
            {
                fmt.FormatFlags |= StringFormatFlags.NoWrap;
                textPath.AddString(label, family, (int)System.Drawing.FontStyle.Bold, emSize, PointF.Empty, fmt);

                RectangleF bounds = textPath.GetBounds();
                if (bounds.Width > 0.1f && bounds.Height > 0.1f)
                {
                    float maxTextW = pillRect.Width * 0.78f;
                    float scale = bounds.Width > maxTextW ? (maxTextW / bounds.Width) : 1.0f;

                    float cx = pillRect.X + pillRect.Width * 0.5f;
                    float cy = pillRect.Y + pillRect.Height * 0.5f;
                    float gx = bounds.X + bounds.Width * 0.5f;
                    float gy = bounds.Y + bounds.Height * 0.5f;

                    using (Matrix m = new Matrix())
                    {
                        m.Translate(cx, cy);
                        if (scale < 1.0f) m.Scale(scale, scale);
                        m.Translate(-gx, -gy);
                        textPath.Transform(m);
                    }

                    if (subtleTextShadow)
                    {
                        using (GraphicsPath shadowPath = (GraphicsPath)textPath.Clone())
                        using (Matrix sm = new Matrix())
                        using (Brush tb = new SolidBrush(Color.FromArgb(108, 8, 34, 96)))
                        {
                            sm.Translate(0f, scaledHeight * 0.045f);
                            shadowPath.Transform(sm);
                            g.FillPath(tb, shadowPath);
                        }
                    }

                    using (Brush fg = new SolidBrush(Color.White))
                    {
                        g.FillPath(fg, textPath);
                    }
                }
            }
        }

        private static void DrawCenteredLabel(Graphics g, string text, RectangleF rect, float emSize)
        {
            using (FontFamily family = PickFontFamily(true))
            using (GraphicsPath textPath = new GraphicsPath())
            using (StringFormat fmt = new StringFormat(StringFormat.GenericTypographic))
            {
                fmt.FormatFlags |= StringFormatFlags.NoWrap;
                textPath.AddString(text, family, (int)System.Drawing.FontStyle.Bold, emSize, PointF.Empty, fmt);

                RectangleF bounds = textPath.GetBounds();
                if (bounds.Width > 0.1f && bounds.Height > 0.1f)
                {
                    float scale = bounds.Width > rect.Width ? (rect.Width / bounds.Width) : 1.0f;
                    float cx = rect.X + rect.Width * 0.5f;
                    float cy = rect.Y + rect.Height * 0.5f;
                    float gx = bounds.X + bounds.Width * 0.5f;
                    float gy = bounds.Y + bounds.Height * 0.5f;

                    using (Matrix m = new Matrix())
                    {
                        m.Translate(cx, cy);
                        if (scale < 1.0f) m.Scale(scale, scale);
                        m.Translate(-gx, -gy);
                        textPath.Transform(m);
                    }

                    using (GraphicsPath shadowPath = (GraphicsPath)textPath.Clone())
                    using (Matrix sm = new Matrix())
                    using (Brush tb = new SolidBrush(Color.FromArgb(95, 8, 30, 80)))
                    {
                        sm.Translate(0f, emSize * 0.06f);
                        shadowPath.Transform(sm);
                        g.FillPath(tb, shadowPath);
                    }

                    using (Brush fg = new SolidBrush(Color.FromArgb(248, 255, 255, 255)))
                    {
                        g.FillPath(fg, textPath);
                    }
                }
            }
        }

        private static FontFamily PickFontFamily(bool preferCjk)
        {
            string[] preferred = preferCjk
                ? new string[] { "Microsoft YaHei UI", "Segoe UI Variable Small", "Segoe UI", "Arial" }
                : new string[] { "Segoe UI Variable Small", "Segoe UI", "Arial" };
            for (int i = 0; i < preferred.Length; i++)
            {
                try
                {
                    return new FontFamily(preferred[i]);
                }
                catch { }
            }
            return FontFamily.GenericSansSerif;
        }

        public static IntPtr CreateNativeOverlayHicon(string label, Color baseColor, string style, float opacity)
        {
            using (Bitmap scaled = RenderLayeredBadge(label, 28, baseColor, style, false, opacity))
            using (Bitmap square = new Bitmap(32, 32, PixelFormat.Format32bppArgb))
            using (Graphics g = Graphics.FromImage(square))
            {
                g.Clear(Color.Transparent);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                float scale = Math.Min(32f / scaled.Width, 32f / scaled.Height);
                float dw = scaled.Width * scale;
                float dh = scaled.Height * scale;
                g.DrawImage(scaled, (32f - dw) * 0.5f, (32f - dh) * 0.5f, dw, dh);
                return square.GetHicon();
            }
        }

        private static GraphicsPath CreatePillPath(RectangleF rect)
        {
            GraphicsPath path = new GraphicsPath();
            float diameter = Math.Min(rect.Width, rect.Height);
            if (Math.Abs(rect.Width - rect.Height) < 1.0f)
            {
                path.AddEllipse(rect);
                return path;
            }
            RectangleF arc = new RectangleF(rect.X, rect.Y, diameter, diameter);
            path.AddArc(arc, 90, 180);
            arc.X = rect.Right - diameter;
            path.AddArc(arc, 270, 180);
            path.CloseFigure();
            return path;
        }
    }

    internal sealed class BadgeOverlayForm : Form
    {
        private bool _shown;
        private int _lastX;
        private int _lastY;
        private int _lastW;
        private int _lastH;
        private string _lastVisualKey = "";

        public bool IsShown { get { return _shown; } }
        public string VisualKey { get { return _lastVisualKey; } }
        public int BitmapWidth { get { return _lastW; } }
        public int BitmapHeight { get { return _lastH; } }

        public BadgeOverlayForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            Size = new System.Drawing.Size(1, 1);
            Location = new System.Drawing.Point(-32000, -32000);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style = NativeMethods.WS_POPUP;
                cp.ExStyle =
                    NativeMethods.WS_EX_TOPMOST |
                    NativeMethods.WS_EX_LAYERED |
                    NativeMethods.WS_EX_TRANSPARENT |
                    NativeMethods.WS_EX_TOOLWINDOW |
                    NativeMethods.WS_EX_NOACTIVATE;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_NCHITTEST)
            {
                m.Result = new IntPtr(NativeMethods.HTTRANSPARENT);
                return;
            }
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            base.WndProc(ref m);
        }

        public void ShowAt(int x, int y, Bitmap premultipliedBitmap, string visualKey, IntPtr trayHandle)
        {
            if (!IsHandleCreated) CreateHandle();
            bool ok = LayeredWindowHelper.Blit(Handle, x, y, premultipliedBitmap, _shown, trayHandle);
            if (!ok)
            {
                _lastVisualKey = "";
                return;
            }
            _lastX = x;
            _lastY = y;
            _lastW = premultipliedBitmap.Width;
            _lastH = premultipliedBitmap.Height;
            _lastVisualKey = visualKey ?? "";
            _shown = true;
        }

        public void MoveOrEnsureAbove(int x, int y, IntPtr trayHandle)
        {
            if (!_shown || !IsHandleCreated) return;

            bool moved = (x != _lastX || y != _lastY);
            bool needsRaise = (trayHandle != IntPtr.Zero && !NativeMethods.IsWindowAbove(Handle, trayHandle));
            if (moved && needsRaise)
            {
                NativeMethods.SetWindowPos(
                    Handle, NativeMethods.HWND_TOPMOST, x, y, 0, 0,
                    NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOSENDCHANGING);
                _lastX = x;
                _lastY = y;
            }
            else if (moved)
            {
                NativeMethods.SetWindowPos(
                    Handle, IntPtr.Zero, x, y, 0, 0,
                    NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOSIZE |
                    NativeMethods.SWP_NOZORDER | NativeMethods.SWP_NOSENDCHANGING);
                _lastX = x;
                _lastY = y;
            }
            else if (needsRaise)
            {
                NativeMethods.SetWindowPos(
                    Handle, NativeMethods.HWND_TOPMOST, 0, 0, 0, 0,
                    NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                    NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOSENDCHANGING);
            }
        }

        public void EnsureAbove(IntPtr trayHandle)
        {
            if (!_shown || !IsHandleCreated) return;
            if (trayHandle != IntPtr.Zero && NativeMethods.IsWindowAbove(Handle, trayHandle))
            {
                return;
            }
            NativeMethods.SetWindowPos(
                Handle, NativeMethods.HWND_TOPMOST, 0, 0, 0, 0,
                NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOSENDCHANGING);
        }

        public void HideOverlay()
        {
            _lastVisualKey = "";
            if (_shown && IsHandleCreated)
            {
                NativeMethods.SetWindowPos(
                    Handle, IntPtr.Zero, 0, 0, 0, 0,
                    NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                    NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOZORDER |
                    NativeMethods.SWP_HIDEWINDOW | NativeMethods.SWP_NOSENDCHANGING);
                _shown = false;
            }
        }
    }

    internal sealed class ClearPillForm : Form
    {
        private bool _shown;
        private bool _hovered;
        private bool _trackingLeave;
        private int _lastX;
        private int _lastY;
        private string _lastLabel = "";
        private double _lastDpi = 1.25;
        private float _lastOpacity = 0.5f;
        private bool _lastLightTheme = false;

        public event EventHandler ClearClicked;

        public ClearPillForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            Size = new System.Drawing.Size(1, 1);
            Location = new System.Drawing.Point(-32000, -32000);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style = NativeMethods.WS_POPUP;
                cp.ExStyle =
                    NativeMethods.WS_EX_TOPMOST |
                    NativeMethods.WS_EX_LAYERED |
                    NativeMethods.WS_EX_TOOLWINDOW |
                    NativeMethods.WS_EX_NOACTIVATE;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            if (m.Msg == NativeMethods.WM_SETCURSOR)
            {
                NativeMethods.SetCursor(Cursors.Hand.Handle);
                m.Result = new IntPtr(1);
                return;
            }
            if (m.Msg == NativeMethods.WM_MOUSEMOVE)
            {
                if (!_trackingLeave && IsHandleCreated)
                {
                    TRACKMOUSEEVENT tme = new TRACKMOUSEEVENT();
                    tme.cbSize = (uint)Marshal.SizeOf(typeof(TRACKMOUSEEVENT));
                    tme.dwFlags = NativeMethods.TME_LEAVE;
                    tme.hwndTrack = Handle;
                    NativeMethods.TrackMouseEvent(ref tme);
                    _trackingLeave = true;
                }
                if (!_hovered)
                {
                    _hovered = true;
                    RedrawCurrent();
                }
                return;
            }
            if (m.Msg == NativeMethods.WM_MOUSELEAVE)
            {
                _trackingLeave = false;
                if (_hovered)
                {
                    _hovered = false;
                    RedrawCurrent();
                }
                return;
            }
            if (m.Msg == NativeMethods.WM_LBUTTONUP)
            {
                _hovered = false;
                _trackingLeave = false;
                EventHandler handler = ClearClicked;
                if (handler != null) handler(this, EventArgs.Empty);
                return;
            }
            base.WndProc(ref m);
        }

        public bool ShowAtCorner(RECT winRect, string corner, string countLabel, double dpiScale, float opacity, bool lightTheme)
        {
            if (!IsHandleCreated) CreateHandle();
            _lastLabel = countLabel;
            _lastDpi = dpiScale;
            _lastOpacity = opacity;
            _lastLightTheme = lightTheme;

            using (Bitmap bmp = BadgeRenderer.RenderClearPill(countLabel, dpiScale, opacity, _hovered, lightTheme))
            {
                int mx = (int)Math.Round(18 * dpiScale);
                int my = (int)Math.Round(16 * dpiScale);
                int x;
                int y;
                if (corner == "top-right")
                {
                    x = winRect.Right - bmp.Width - mx;
                    y = winRect.Top + (int)Math.Round(48 * dpiScale);
                }
                else if (corner == "bottom-left")
                {
                    x = winRect.Left + mx;
                    y = winRect.Bottom - bmp.Height - my;
                }
                else
                {
                    x = winRect.Right - bmp.Width - mx;
                    y = winRect.Bottom - bmp.Height - my;
                }

                _lastX = x;
                _lastY = y;
                if (LayeredWindowHelper.Blit(Handle, x, y, bmp, _shown, IntPtr.Zero))
                {
                    _shown = true;
                    return true;
                }
                return false;
            }
        }

        private void RedrawCurrent()
        {
            if (!_shown || !IsHandleCreated || string.IsNullOrEmpty(_lastLabel)) return;
            using (Bitmap bmp = BadgeRenderer.RenderClearPill(_lastLabel, _lastDpi, _lastOpacity, _hovered, _lastLightTheme))
            {
                LayeredWindowHelper.Blit(Handle, _lastX, _lastY, bmp, true, IntPtr.Zero);
            }
        }

        public void HidePill()
        {
            _hovered = false;
            _trackingLeave = false;
            if (_shown && IsHandleCreated)
            {
                NativeMethods.SetWindowPos(
                    Handle, IntPtr.Zero, 0, 0, 0, 0,
                    NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                    NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOZORDER |
                    NativeMethods.SWP_HIDEWINDOW | NativeMethods.SWP_NOSENDCHANGING);
                _shown = false;
            }
        }
    }

    internal sealed class MarshalerControl : Control
    {
        private readonly uint _taskbarCreatedMsg;
        public event EventHandler TaskbarRestarted;

        public MarshalerControl(uint taskbarCreatedMsg)
        {
            _taskbarCreatedMsg = taskbarCreatedMsg;
        }

        protected override void WndProc(ref Message m)
        {
            if (_taskbarCreatedMsg != 0 && unchecked((uint)m.Msg) == _taskbarCreatedMsg)
            {
                EventHandler handler = TaskbarRestarted;
                if (handler != null) handler(this, EventArgs.Empty);
            }
            base.WndProc(ref m);
        }
    }

    internal static class LayeredWindowHelper
    {
        public static bool Blit(
            IntPtr hwnd, int x, int y, Bitmap premultipliedBitmap,
            bool alreadyShown, IntPtr ensureAboveHwnd)
        {
            IntPtr screenDc = NativeMethods.GetDC(IntPtr.Zero);
            if (screenDc == IntPtr.Zero) return false;
            IntPtr memDc = NativeMethods.CreateCompatibleDC(screenDc);
            if (memDc == IntPtr.Zero)
            {
                NativeMethods.ReleaseDC(IntPtr.Zero, screenDc);
                return false;
            }
            IntPtr hBitmap = IntPtr.Zero;
            IntPtr oldBitmap = IntPtr.Zero;

            try
            {
                hBitmap = premultipliedBitmap.GetHbitmap(Color.FromArgb(0));
                oldBitmap = NativeMethods.SelectObject(memDc, hBitmap);

                SIZE size = new SIZE(premultipliedBitmap.Width, premultipliedBitmap.Height);
                POINT srcPoint = new POINT(0, 0);
                POINT dstPoint = new POINT(x, y);
                BLENDFUNCTION blend = new BLENDFUNCTION();
                blend.BlendOp = NativeMethods.AC_SRC_OVER;
                blend.BlendFlags = 0;
                blend.SourceConstantAlpha = 255;
                blend.AlphaFormat = NativeMethods.AC_SRC_ALPHA;

                bool updated = NativeMethods.UpdateLayeredWindow(
                    hwnd, screenDc, ref dstPoint, ref size,
                    memDc, ref srcPoint, 0, ref blend, NativeMethods.ULW_ALPHA);
                if (!updated)
                {
                    return false;
                }

                if (!alreadyShown)
                {
                    NativeMethods.SetWindowPos(
                        hwnd, NativeMethods.HWND_TOPMOST, 0, 0, 0, 0,
                        NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                        NativeMethods.SWP_NOSIZE | NativeMethods.SWP_SHOWWINDOW |
                        NativeMethods.SWP_NOSENDCHANGING);
                }
                else if (ensureAboveHwnd != IntPtr.Zero && !NativeMethods.IsWindowAbove(hwnd, ensureAboveHwnd))
                {
                    NativeMethods.SetWindowPos(
                        hwnd, NativeMethods.HWND_TOPMOST, 0, 0, 0, 0,
                        NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOMOVE |
                        NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOSENDCHANGING);
                }
                return true;
            }
            finally
            {
                if (oldBitmap != IntPtr.Zero) NativeMethods.SelectObject(memDc, oldBitmap);
                if (hBitmap != IntPtr.Zero) NativeMethods.DeleteObject(hBitmap);
                NativeMethods.DeleteDC(memDc);
                NativeMethods.ReleaseDC(IntPtr.Zero, screenDc);
            }
        }
    }

    internal sealed class HostContext : ApplicationContext
    {
        private const int MaxWriteQueueSize = 256;
        private readonly object _writeLock = new object();
        private readonly Queue<string> _writeQueue = new Queue<string>();
        private bool _writeClosing = false;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly Dictionary<IntPtr, BadgeOverlayForm> _overlays = new Dictionary<IntPtr, BadgeOverlayForm>();
        private readonly HashSet<IntPtr> _nativeOverlayHandles = new HashSet<IntPtr>();
        private readonly MarshalerControl _marshaler;
        private readonly ClearPillForm _clearPill;
        private readonly int _parentPid;
        private readonly string _pipeName;
        private readonly string _handshakeToken;
        private readonly bool _hasUiAccess;
        private readonly uint _taskbarCreatedMsg;

        private NamedPipeClientStream _pipeClient;
        private StreamReader _inputReader;
        private StreamWriter _outputWriter;

        private NotifyIcon _trayIcon;
        private ContextMenuStrip _trayMenu;
        private Icon _currentTrayIcon;
        private Font _menuFontRegular;
        private Font _menuFontBold;
        private ToolStripMenuItem _miClear;
        private Dictionary<string, ToolStripMenuItem> _styleItems = new Dictionary<string, ToolStripMenuItem>();
        private Dictionary<string, ToolStripMenuItem> _modeItems = new Dictionary<string, ToolStripMenuItem>();
        private Dictionary<string, ToolStripMenuItem> _clearModeItems = new Dictionary<string, ToolStripMenuItem>();
        private Dictionary<string, ToolStripMenuItem> _cornerItems = new Dictionary<string, ToolStripMenuItem>();
        private ToolStripMenuItem _miFloatingPill;

        private string _lastTrayIconKey = "";
        private string _lastTrayTooltip = "";
        private bool _trayVisibleApplied = false;
        private bool _lastTrayVisible = false;
        private bool _trayFilterApplied = false;
        private string _lastNativeOverlayKey = "";

        private int _count = 0;
        private int _maxCount = 99;
        private string _mode = "top-right";
        private string _style = "accent";
        private float _opacity = 0.50f;
        private Color _badgeColor = Color.FromArgb(255, 66, 133, 244);
        private string _clearMode = "window-focus";
        private bool _showTray = true;
        private bool _showPill = true;
        private string _pillCorner = "bottom-right";

        private bool _exiting = false;
        private bool _inWinEvent = false;
        private int _uiaBusy = 0;
        private IntPtr _foregroundAgyHwnd = IntPtr.Zero;
        private bool _wasAgyFocused = false;
        private bool _pendingFocusClear = false;
        private RECT _lastPillWinRect;
        private string _lastPillKey = "";

        private List<ButtonPlacement> _lastPlacements = new List<ButtonPlacement>();
        private readonly Dictionary<IntPtr, int> _trayMissCounts = new Dictionary<IntPtr, int>();
        private string _lastWindowStateJson = "";

        private NativeMethods.WinEventDelegate _winEventCallback;
        private IntPtr _hookForeground = IntPtr.Zero;
        private IntPtr _hookCapture = IntPtr.Zero;
        private IntPtr _hookSwitchMin = IntPtr.Zero;

        private System.Windows.Forms.Timer _focusTimer;
        private System.Windows.Forms.Timer _uiaTimer;
        private System.Windows.Forms.Timer _zOrderTimer;
        private System.Windows.Forms.Timer _zOrderBurstTimer;
        private int _zOrderBurstRemaining = 0;

        public HostContext(int parentPid, string pipeName, string tokenFile)
        {
            _parentPid = parentPid;
            _pipeName = pipeName ?? "";
            _handshakeToken = ReadValidatedTokenFile(tokenFile);
            _hasUiAccess = NativeMethods.HasUiAccessToken();
            _taskbarCreatedMsg = NativeMethods.RegisterWindowMessage("TaskbarCreated");

            Encoding utf8NoBom = new UTF8Encoding(false);
            if (!string.IsNullOrEmpty(_pipeName))
            {
                try
                {
                    _pipeClient = new NamedPipeClientStream(".", _pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                    _pipeClient.Connect(5000);
                    _inputReader = new StreamReader(_pipeClient, utf8NoBom, false, 4096, true);
                    _outputWriter = new StreamWriter(_pipeClient, utf8NoBom, 4096, true);
                    _outputWriter.AutoFlush = true;
                }
                catch
                {
                    _exiting = true;
                    DisposePipeTransport();
                    Environment.Exit(2);
                    return;
                }
            }
            else
            {
                _inputReader = new StreamReader(Console.OpenStandardInput(), utf8NoBom, false, 4096, true);
                _outputWriter = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom, 4096, true);
                _outputWriter.AutoFlush = true;
            }

            _marshaler = new MarshalerControl(_taskbarCreatedMsg);
            _marshaler.CreateControl();
            _marshaler.TaskbarRestarted += delegate
            {
                OnTaskbarRestarted();
            };
            if (_hasUiAccess && _taskbarCreatedMsg != 0)
            {
                NativeMethods.AllowMessageForWindow(_marshaler.Handle, _taskbarCreatedMsg);
            }

            _clearPill = new ClearPillForm();
            _clearPill.ClearClicked += delegate
            {
                EmitAction("clear", "pill", null, null);
            };

            InitTrayIcon();
            if (_hasUiAccess)
            {
                _trayFilterApplied = NativeMethods.AllowTrayMessagesForNotifyIcon(_trayIcon, _taskbarCreatedMsg);
            }
            InitWinEventHooks();

            _focusTimer = new System.Windows.Forms.Timer();
            _focusTimer.Interval = 250;
            _focusTimer.Tick += OnFocusTick;
            _focusTimer.Start();

            _uiaTimer = new System.Windows.Forms.Timer();
            _uiaTimer.Interval = 700;
            _uiaTimer.Tick += OnUiaTick;
            _uiaTimer.Start();

            if (!_hasUiAccess)
            {
                _zOrderTimer = new System.Windows.Forms.Timer();
                _zOrderTimer.Interval = 500;
                _zOrderTimer.Tick += OnZOrderTick;
                _zOrderTimer.Start();

                _zOrderBurstTimer = new System.Windows.Forms.Timer();
                _zOrderBurstTimer.Interval = 16;
                _zOrderBurstTimer.Tick += OnZOrderBurstTick;
            }

            Thread writerThread = new Thread(WriteOutputLoop);
            writerThread.IsBackground = true;
            writerThread.Start();

            Thread stdinThread = new Thread(ReadStdinLoop);
            stdinThread.IsBackground = true;
            stdinThread.Start();

            Dictionary<string, object> readyPayload = new Dictionary<string, object>();
            readyPayload["type"] = "ready";
            readyPayload["pid"] = Process.GetCurrentProcess().Id;
            readyPayload["uiAccess"] = _hasUiAccess;
            if (!string.IsNullOrEmpty(_handshakeToken))
            {
                readyPayload["token"] = _handshakeToken;
            }
            EmitLine(_json.Serialize(readyPayload));

            HandleFocusAndOverlaySync(true);
            TriggerUiaRefresh();
        }

        private static string ReadValidatedTokenFile(string tokenFile)
        {
            if (string.IsNullOrEmpty(tokenFile)) return "";
            try
            {
                string fileName = Path.GetFileName(tokenFile);
                if (string.IsNullOrEmpty(fileName) || !fileName.StartsWith("handshake.", StringComparison.Ordinal) ||
                    !fileName.EndsWith(".tmp", StringComparison.Ordinal))
                {
                    return "";
                }
                FileInfo fi = new FileInfo(tokenFile);
                if (!fi.Exists || (fi.Attributes & FileAttributes.ReparsePoint) != 0 || fi.Length <= 0 || fi.Length > 256)
                {
                    return "";
                }
                string token = File.ReadAllText(tokenFile, Encoding.UTF8).Trim();
                if (token.Length != 48) return "";
                for (int i = 0; i < token.Length; i++)
                {
                    char ch = token[i];
                    bool isHex = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f');
                    if (!isHex) return "";
                }
                return token;
            }
            catch
            {
                return "";
            }
        }

        private void OnTaskbarRestarted()
        {
            if (_exiting) return;
            _lastNativeOverlayKey = "";
            _trayMissCounts.Clear();
            if (_count > 0)
            {
                if (_mode == "native-overlay")
                {
                    ApplyNativeOverlays();
                }
                else if (!_pendingFocusClear)
                {
                    TriggerUiaRefresh();
                }
            }
        }

        private void InitWinEventHooks()
        {
            _winEventCallback = new NativeMethods.WinEventDelegate(OnWinEvent);
            uint flags = NativeMethods.WINEVENT_OUTOFCONTEXT | NativeMethods.WINEVENT_SKIPOWNPROCESS;
            try
            {
                _hookForeground = NativeMethods.SetWinEventHook(
                    NativeMethods.EVENT_SYSTEM_FOREGROUND,
                    NativeMethods.EVENT_SYSTEM_FOREGROUND,
                    IntPtr.Zero, _winEventCallback, 0, 0, flags);
                if (!_hasUiAccess)
                {
                    _hookCapture = NativeMethods.SetWinEventHook(
                        NativeMethods.EVENT_SYSTEM_CAPTURESTART,
                        NativeMethods.EVENT_SYSTEM_CAPTUREEND,
                        IntPtr.Zero, _winEventCallback, 0, 0, flags);
                }
                _hookSwitchMin = NativeMethods.SetWinEventHook(
                    NativeMethods.EVENT_SYSTEM_SWITCHSTART,
                    NativeMethods.EVENT_SYSTEM_MINIMIZEEND,
                    IntPtr.Zero, _winEventCallback, 0, 0, flags);
            }
            catch { }
        }

        private void OnWinEvent(
            IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
            int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
        {
            if (_exiting || _inWinEvent) return;
            _inWinEvent = true;
            try
            {
                if (eventType == NativeMethods.EVENT_SYSTEM_FOREGROUND ||
                    eventType == NativeMethods.EVENT_SYSTEM_SWITCHEND ||
                    eventType == NativeMethods.EVENT_SYSTEM_MINIMIZEEND)
                {
                    IntPtr fg = NativeMethods.GetForegroundWindow();
                    bool fgIsAgy = IsAntigravityWindowFast(fg);
                    if (fgIsAgy && !_wasAgyFocused && _clearMode == "window-focus" && _count > 0)
                    {
                        _pendingFocusClear = true;
                        HideAllTopRightOverlays();
                        _clearPill.HidePill();
                        _lastPillKey = "";
                        if (_nativeOverlayHandles.Count > 0)
                        {
                            ClearAllNativeOverlays();
                        }
                    }
                    else if (!_hasUiAccess && !fgIsAgy && _count > 0 && _mode == "top-right" && !_pendingFocusClear)
                    {
                        EnsureOverlaysAboveTrays();
                        StartZOrderBurst();
                    }

                    HandleFocusAndOverlaySync(false);
                }
                else
                {
                    if (!_hasUiAccess && _count > 0 && _mode == "top-right" && !_pendingFocusClear)
                    {
                        EnsureOverlaysAboveTrays();
                        StartZOrderBurst();
                    }
                }
            }
            catch { }
            finally
            {
                _inWinEvent = false;
            }
        }

        private void InitTrayIcon()
        {
            _trayMenu = new ContextMenuStrip();

            _miClear = new ToolStripMenuItem(UiText.MenuClear(0));
            _menuFontRegular = new Font(_miClear.Font, System.Drawing.FontStyle.Regular);
            _menuFontBold = new Font(_miClear.Font, System.Drawing.FontStyle.Bold);
            _miClear.Click += delegate { EmitAction("clear", "tray", null, null); };
            _trayMenu.Items.Add(_miClear);

            ToolStripMenuItem miTest = new ToolStripMenuItem(UiText.MenuTest);
            miTest.Click += delegate { EmitAction("test", "tray", null, null); };
            _trayMenu.Items.Add(miTest);

            _trayMenu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem styleMenu = new ToolStripMenuItem(UiText.MenuStyle);
            AddChoiceItem(styleMenu, _styleItems, "accent", "Accent Glass", "badgeStyle");
            AddChoiceItem(styleMenu, _styleItems, "fluent", "Fluent Red", "badgeStyle");
            AddChoiceItem(styleMenu, _styleItems, "minimal", "Minimal Red", "badgeStyle");
            AddChoiceItem(styleMenu, _styleItems, "classic", "Classic Ring", "badgeStyle");
            _trayMenu.Items.Add(styleMenu);

            ToolStripMenuItem modeMenu = new ToolStripMenuItem(UiText.MenuMode);
            AddChoiceItem(modeMenu, _modeItems, "top-right", UiText.ModeTopRight, "badgeMode");
            AddChoiceItem(modeMenu, _modeItems, "native-overlay", UiText.ModeNative, "badgeMode");
            _trayMenu.Items.Add(modeMenu);

            ToolStripMenuItem clearMenu = new ToolStripMenuItem(UiText.MenuClearMode);
            AddChoiceItem(clearMenu, _clearModeItems, "active-conversation", UiText.ClearPerConvo, "clearMode");
            AddChoiceItem(clearMenu, _clearModeItems, "window-focus", UiText.ClearOnFocus, "clearMode");
            _trayMenu.Items.Add(clearMenu);

            _trayMenu.Items.Add(new ToolStripSeparator());

            _miFloatingPill = new ToolStripMenuItem(UiText.MenuFloatingPill);
            _miFloatingPill.Checked = _showPill;
            _miFloatingPill.Click += delegate
            {
                EmitAction("set_config", "tray", "showFloatingPill", !_showPill);
            };
            _trayMenu.Items.Add(_miFloatingPill);

            ToolStripMenuItem cornerMenu = new ToolStripMenuItem(UiText.MenuPillCorner);
            AddChoiceItem(cornerMenu, _cornerItems, "bottom-right", UiText.CornerBottomRight, "floatingPillCorner");
            AddChoiceItem(cornerMenu, _cornerItems, "top-right", UiText.CornerTopRight, "floatingPillCorner");
            AddChoiceItem(cornerMenu, _cornerItems, "bottom-left", UiText.CornerBottomLeft, "floatingPillCorner");
            _trayMenu.Items.Add(cornerMenu);

            _trayIcon = new NotifyIcon();
            _trayIcon.ContextMenuStrip = _trayMenu;
            _trayIcon.MouseClick += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    EmitAction("clear", "tray", null, null);
                }
            };

            UpdateTrayPresentation();
        }

        private void AddChoiceItem(
            ToolStripMenuItem parent,
            Dictionary<string, ToolStripMenuItem> map,
            string value,
            string label,
            string configKey)
        {
            ToolStripMenuItem item = new ToolStripMenuItem(label);
            item.Click += delegate
            {
                EmitAction("set_config", "tray", configKey, value);
            };
            parent.DropDownItems.Add(item);
            map[value] = item;
        }

        private void UpdateTrayPresentation()
        {
            if (_trayIcon == null || _exiting) return;

            _miClear.Text = UiText.MenuClear(_count);
            _miClear.Enabled = _count > 0;
            Font targetFont = _count > 0 ? _menuFontBold : _menuFontRegular;
            if (targetFont != null && _miClear.Font != targetFont)
            {
                _miClear.Font = targetFont;
            }

            foreach (KeyValuePair<string, ToolStripMenuItem> kv in _styleItems) kv.Value.Checked = (kv.Key == _style);
            foreach (KeyValuePair<string, ToolStripMenuItem> kv in _modeItems) kv.Value.Checked = (kv.Key == _mode);
            foreach (KeyValuePair<string, ToolStripMenuItem> kv in _clearModeItems) kv.Value.Checked = (kv.Key == _clearMode);
            foreach (KeyValuePair<string, ToolStripMenuItem> kv in _cornerItems) kv.Value.Checked = (kv.Key == _pillCorner);
            _miFloatingPill.Checked = _showPill;

            string tip = UiText.TrayTooltip(_count);
            if (tip.Length > 63) tip = tip.Substring(0, 63);
            if (tip != _lastTrayTooltip)
            {
                _lastTrayTooltip = tip;
                _trayIcon.Text = tip;
            }

            if (!_showTray)
            {
                if (!_trayVisibleApplied || _lastTrayVisible)
                {
                    _trayIcon.Visible = false;
                    _trayVisibleApplied = true;
                    _lastTrayVisible = false;
                }
                return;
            }

            string trayKey = string.Format(
                "{0}|{1}|{2}|{3}|{4}",
                _count, _maxCount, _badgeColor.ToArgb(), _style, (int)Math.Round(_opacity * 100f));
            if (trayKey != _lastTrayIconKey)
            {
                Icon nextIcon = BadgeRenderer.CreateTrayIcon(_count, _maxCount, _badgeColor, _style, _opacity);
                Icon oldIcon = _currentTrayIcon;
                _currentTrayIcon = nextIcon;
                _lastTrayIconKey = trayKey;
                _trayIcon.Icon = nextIcon;
                if (oldIcon != null)
                {
                    try { oldIcon.Dispose(); } catch { }
                }
            }

            if (!_trayVisibleApplied || !_lastTrayVisible)
            {
                _trayIcon.Visible = true;
                _trayVisibleApplied = true;
                _lastTrayVisible = true;
            }
            if (_hasUiAccess && !_trayFilterApplied)
            {
                _trayFilterApplied = NativeMethods.AllowTrayMessagesForNotifyIcon(_trayIcon, _taskbarCreatedMsg);
            }
        }

        private void UpdateFloatingPill(bool force)
        {
            if (_exiting || _pendingFocusClear || _count <= 0 || !_showPill ||
                _foregroundAgyHwnd == IntPtr.Zero || NativeMethods.IsIconic(_foregroundAgyHwnd))
            {
                _clearPill.HidePill();
                _lastPillKey = "";
                return;
            }

            RECT wr;
            if (!NativeMethods.GetVisibleWindowRect(_foregroundAgyHwnd, out wr) || wr.Width < 260 || wr.Height < 160)
            {
                _clearPill.HidePill();
                _lastPillKey = "";
                return;
            }

            double dpiScale = NativeMethods.GetWindowDpiScale(_foregroundAgyHwnd);
            string label = BadgeRenderer.FormatLabel(_count, _maxCount);
            bool light = BadgeRenderer.IsLightTaskbar();
            string key = string.Format(
                "{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}",
                wr.Left, wr.Top, wr.Right, wr.Bottom, _pillCorner, label, Math.Round(_opacity, 2), light);

            if (!force && key == _lastPillKey)
            {
                return;
            }

            if (_clearPill.ShowAtCorner(wr, _pillCorner, label, dpiScale, _opacity, light))
            {
                _lastPillWinRect = wr;
                _lastPillKey = key;
            }
            else
            {
                _lastPillKey = "";
            }
        }

        private void ReadStdinLoop()
        {
            try
            {
                TextReader reader = _inputReader;
                if (reader == null) return;
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    if (string.IsNullOrWhiteSpace(line)) continue;
                    HandleCommandLine(line);
                }
            }
            catch { }
            finally
            {
                BeginInvokeSafe(Shutdown);
            }
        }

        private void HandleCommandLine(string line)
        {
            try
            {
                Dictionary<string, object> msg = _json.Deserialize<Dictionary<string, object>>(line);
                if (msg == null) return;
                string cmd = msg.ContainsKey("cmd") && msg["cmd"] != null ? msg["cmd"].ToString() : "set";

                if (cmd == "quit")
                {
                    BeginInvokeSafe(Shutdown);
                    return;
                }
                if (cmd == "ping")
                {
                    EmitLine("{\"type\":\"pong\"}");
                    return;
                }
                if (cmd == "set")
                {
                    int nextCount = msg.ContainsKey("count") ? Convert.ToInt32(msg["count"]) : 0;
                    int nextMax = msg.ContainsKey("maxCount") ? Convert.ToInt32(msg["maxCount"]) : 99;
                    string nextMode = msg.ContainsKey("mode") && msg["mode"] != null ? msg["mode"].ToString() : "top-right";
                    string nextStyle = msg.ContainsKey("style") && msg["style"] != null ? msg["style"].ToString() : "accent";
                    string nextColorHex = msg.ContainsKey("color") && msg["color"] != null ? msg["color"].ToString() : "#4285F4";
                    float nextOpacity = msg.ContainsKey("opacity") ? Convert.ToSingle(msg["opacity"]) : 0.50f;
                    string nextClearMode = msg.ContainsKey("clearMode") && msg["clearMode"] != null ? msg["clearMode"].ToString() : "window-focus";
                    bool nextShowTray = !msg.ContainsKey("showTray") || Convert.ToBoolean(msg["showTray"]);
                    bool nextShowPill = !msg.ContainsKey("showPill") || Convert.ToBoolean(msg["showPill"]);
                    string nextPillCorner = msg.ContainsKey("pillCorner") && msg["pillCorner"] != null ? msg["pillCorner"].ToString() : "bottom-right";

                    if (nextCount < 0) nextCount = 0;
                    if (nextMax < 1) nextMax = 99;
                    if (nextOpacity < 0.30f) nextOpacity = 0.30f;
                    if (nextOpacity > 1.0f) nextOpacity = 1.0f;
                    if (nextMode != "top-right" && nextMode != "native-overlay") nextMode = "top-right";
                    if (nextStyle != "fluent" && nextStyle != "minimal" && nextStyle != "accent" && nextStyle != "classic") nextStyle = "accent";
                    if (nextClearMode != "active-conversation" && nextClearMode != "window-focus") nextClearMode = "window-focus";
                    if (nextPillCorner != "bottom-right" && nextPillCorner != "top-right" && nextPillCorner != "bottom-left") nextPillCorner = "bottom-right";

                    Color nextColor = BadgeRenderer.ParseHexColor(nextColorHex, Color.FromArgb(255, 66, 133, 244));

                    BeginInvokeSafe(delegate
                    {
                        ApplyState(
                            nextCount, nextMax, nextMode, nextStyle, nextOpacity, nextColor,
                            nextClearMode, nextShowTray, nextShowPill, nextPillCorner);
                    });
                }
            }
            catch (Exception ex)
            {
                EmitError("command_parse_error", ex.Message);
            }
        }

        private void ApplyState(
            int count, int maxCount, string mode, string style, float opacity, Color badgeColor,
            string clearMode, bool showTray, bool showPill, string pillCorner)
        {
            if (_exiting) return;
            string prevMode = _mode;
            string prevClearMode = _clearMode;
            _pendingFocusClear = false;
            _count = count;
            _maxCount = maxCount;
            _mode = mode;
            _style = style;
            _opacity = opacity;
            _badgeColor = badgeColor;
            _clearMode = clearMode;
            _showTray = showTray;
            _showPill = showPill;
            _pillCorner = pillCorner;

            if (prevClearMode != _clearMode)
            {
                EmitWindowState(false);
            }

            UpdateTrayPresentation();
            UpdateFloatingPill(true);

            if (_count <= 0)
            {
                HideAllTopRightOverlays();
                if (_nativeOverlayHandles.Count > 0)
                {
                    ClearAllNativeOverlays();
                }
                EmitApplied();
                return;
            }

            if (_mode == "native-overlay")
            {
                HideAllTopRightOverlays();
                ApplyNativeOverlays();
                EmitApplied();
            }
            else
            {
                if (prevMode == "native-overlay" || _nativeOverlayHandles.Count > 0)
                {
                    ClearAllNativeOverlays();
                }
                RenderTopRightFromCache();
                TriggerUiaRefresh();
                EmitApplied();
            }
        }

        private void OnFocusTick(object sender, EventArgs e)
        {
            if (_exiting) return;
            if (_parentPid > 0 && !IsProcessRunning(_parentPid))
            {
                Shutdown();
                return;
            }
            HandleFocusAndOverlaySync(false);
        }

        private void HandleFocusAndOverlaySync(bool forceEmit)
        {
            if (_exiting) return;
            bool agyFocused = EmitWindowState(forceEmit);
            bool enteredAgy = !_wasAgyFocused && agyFocused;
            _wasAgyFocused = agyFocused;

            if (!agyFocused)
            {
                _pendingFocusClear = false;
            }

            if (enteredAgy && _clearMode == "window-focus" && _count > 0)
            {
                _pendingFocusClear = true;
                HideAllTopRightOverlays();
                _clearPill.HidePill();
                _lastPillKey = "";
                if (_nativeOverlayHandles.Count > 0)
                {
                    ClearAllNativeOverlays();
                }
                return;
            }

            if (_count > 0 && _mode == "top-right" && !_pendingFocusClear)
            {
                if (RefreshFullscreenFlagsImmediate())
                {
                    RenderTopRightFromCache();
                }
            }

            UpdateFloatingPill(false);
        }

        private bool RefreshFullscreenFlagsImmediate()
        {
            bool changed = false;
            for (int i = 0; i < _lastPlacements.Count; i++)
            {
                ButtonPlacement p = _lastPlacements[i];
                IntPtr mon = NativeMethods.MonitorFromWindow(p.TrayHandle, NativeMethods.MONITOR_DEFAULTTONEAREST);
                MONITORINFO mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                bool covered = NativeMethods.GetMonitorInfo(mon, ref mi) && IsMonitorCoveredByFullscreen(mon, mi.rcMonitor);
                if (covered != p.CoveredByFullscreen)
                {
                    p.CoveredByFullscreen = covered;
                    changed = true;
                }
            }
            return changed;
        }

        private static bool IsAntigravityWindowFast(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !NativeMethods.IsWindowVisible(hwnd)) return false;
            StringBuilder cls = new StringBuilder(64);
            NativeMethods.GetClassName(hwnd, cls, cls.Capacity);
            if (!string.Equals(cls.ToString(), "Chrome_WidgetWin_1", StringComparison.Ordinal))
            {
                return false;
            }
            if (NativeMethods.GetWindowTextLength(hwnd) <= 0) return false;
            uint pid;
            NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return false;
            try
            {
                using (Process p = Process.GetProcessById(unchecked((int)pid)))
                {
                    return string.Equals(p.ProcessName, "Antigravity", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool IsProcessRunning(int pid)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    return !p.HasExited;
                }
            }
            catch
            {
                return false;
            }
        }

        private void OnUiaTick(object sender, EventArgs e)
        {
            if (_exiting || _pendingFocusClear) return;
            if (_count > 0 && _mode == "top-right")
            {
                TriggerUiaRefresh();
            }
            else if (_count > 0 && _mode == "native-overlay")
            {
                ApplyNativeOverlays();
            }
        }

        private void OnZOrderTick(object sender, EventArgs e)
        {
            if (_exiting || _pendingFocusClear) return;
            if (_count > 0 && _mode == "top-right")
            {
                EnsureOverlaysAboveTrays();
            }
        }

        private void StartZOrderBurst()
        {
            _zOrderBurstRemaining = 6;
            if (_zOrderBurstTimer != null && !_zOrderBurstTimer.Enabled)
            {
                _zOrderBurstTimer.Start();
            }
        }

        private void OnZOrderBurstTick(object sender, EventArgs e)
        {
            if (_exiting || _pendingFocusClear || _count <= 0 || _mode != "top-right" || _zOrderBurstRemaining <= 0)
            {
                _zOrderBurstRemaining = 0;
                if (_zOrderBurstTimer != null) _zOrderBurstTimer.Stop();
                return;
            }
            _zOrderBurstRemaining--;
            EnsureOverlaysAboveTrays();
            if (_zOrderBurstRemaining <= 0 && _zOrderBurstTimer != null)
            {
                _zOrderBurstTimer.Stop();
            }
        }

        private void EnsureOverlaysAboveTrays()
        {
            foreach (KeyValuePair<IntPtr, BadgeOverlayForm> kv in _overlays)
            {
                kv.Value.EnsureAbove(kv.Key);
            }
        }

        private void TriggerUiaRefresh()
        {
            if (Interlocked.CompareExchange(ref _uiaBusy, 1, 0) != 0)
            {
                return;
            }
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    List<ButtonPlacement> found = FindAntigravityTaskbarButtons();
                    BeginInvokeSafe(delegate
                    {
                        if (_exiting) return;
                        int prevButtons = _lastPlacements.Count;
                        _lastPlacements = MergePlacementsWithGrace(found);
                        if (_count > 0 && _mode == "top-right" && !_pendingFocusClear)
                        {
                            RenderTopRightFromCache();
                            if (_lastPlacements.Count != prevButtons)
                            {
                                EmitApplied();
                            }
                        }
                    });
                }
                catch (Exception ex)
                {
                    EmitError("uia_refresh_error", ex.Message);
                }
                finally
                {
                    Interlocked.Exchange(ref _uiaBusy, 0);
                }
            });
        }

        private List<ButtonPlacement> MergePlacementsWithGrace(List<ButtonPlacement> found)
        {
            Dictionary<IntPtr, ButtonPlacement> byTray = new Dictionary<IntPtr, ButtonPlacement>();
            for (int i = 0; i < found.Count; i++)
            {
                ButtonPlacement p = found[i];
                byTray[p.TrayHandle] = p;
                _trayMissCounts[p.TrayHandle] = 0;
            }

            List<ButtonPlacement> merged = new List<ButtonPlacement>(found);
            for (int i = 0; i < _lastPlacements.Count; i++)
            {
                ButtonPlacement prev = _lastPlacements[i];
                if (byTray.ContainsKey(prev.TrayHandle))
                {
                    continue;
                }
                if (!NativeMethods.IsWindowVisible(prev.TrayHandle))
                {
                    _trayMissCounts.Remove(prev.TrayHandle);
                    continue;
                }
                int misses = 0;
                _trayMissCounts.TryGetValue(prev.TrayHandle, out misses);
                misses++;
                if (misses < 3)
                {
                    _trayMissCounts[prev.TrayHandle] = misses;
                    IntPtr mon = NativeMethods.MonitorFromWindow(prev.TrayHandle, NativeMethods.MONITOR_DEFAULTTONEAREST);
                    MONITORINFO mi = new MONITORINFO();
                    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                    prev.CoveredByFullscreen =
                        NativeMethods.GetMonitorInfo(mon, ref mi) && IsMonitorCoveredByFullscreen(mon, mi.rcMonitor);
                    merged.Add(prev);
                }
                else
                {
                    _trayMissCounts.Remove(prev.TrayHandle);
                }
            }
            return merged;
        }

        private void RenderTopRightFromCache()
        {
            if (_count <= 0 || _mode != "top-right" || _pendingFocusClear)
            {
                HideAllTopRightOverlays();
                return;
            }

            string label = BadgeRenderer.FormatLabel(_count, _maxCount);
            bool lightTaskbar = BadgeRenderer.IsLightTaskbar();
            HashSet<IntPtr> activeTrays = new HashSet<IntPtr>();

            foreach (ButtonPlacement p in _lastPlacements)
            {
                if (p.CoveredByFullscreen || p.Width < 12 || p.Height < 12)
                {
                    continue;
                }

                activeTrays.Add(p.TrayHandle);
                BadgeOverlayForm form;
                if (!_overlays.TryGetValue(p.TrayHandle, out form))
                {
                    form = new BadgeOverlayForm();
                    _overlays[p.TrayHandle] = form;
                }

                int badgeHeight = BadgeRenderer.ComputeBadgeHeight(p.Height);
                string visualKey = string.Format(
                    "{0}|{1}|{2}|{3}|{4}|{5}",
                    label, badgeHeight, _badgeColor.ToArgb(), _style, lightTaskbar, (int)Math.Round(_opacity * 100f));

                IntPtr zTarget = _hasUiAccess ? IntPtr.Zero : p.TrayHandle;
                if (form.IsShown && form.VisualKey == visualKey && form.BitmapWidth > 0 && form.BitmapHeight > 0)
                {
                    System.Drawing.Point pos = BadgeRenderer.ComputeBadgeTopLeft(
                        p.Left, p.Top, p.Width, p.Height, form.BitmapWidth, form.BitmapHeight);
                    form.MoveOrEnsureAbove(pos.X, pos.Y, zTarget);
                }
                else
                {
                    using (Bitmap bmp = BadgeRenderer.RenderLayeredBadge(label, badgeHeight, _badgeColor, _style, lightTaskbar, _opacity))
                    {
                        System.Drawing.Point pos = BadgeRenderer.ComputeBadgeTopLeft(
                            p.Left, p.Top, p.Width, p.Height, bmp.Width, bmp.Height);
                        form.ShowAt(pos.X, pos.Y, bmp, visualKey, zTarget);
                    }
                }
            }

            List<IntPtr> staleTrays = null;
            foreach (KeyValuePair<IntPtr, BadgeOverlayForm> kv in _overlays)
            {
                if (!activeTrays.Contains(kv.Key))
                {
                    kv.Value.HideOverlay();
                    if (!NativeMethods.IsWindowVisible(kv.Key))
                    {
                        if (staleTrays == null) staleTrays = new List<IntPtr>();
                        staleTrays.Add(kv.Key);
                    }
                }
            }
            if (staleTrays != null)
            {
                for (int i = 0; i < staleTrays.Count; i++)
                {
                    IntPtr key = staleTrays[i];
                    BadgeOverlayForm stale;
                    if (_overlays.TryGetValue(key, out stale))
                    {
                        _overlays.Remove(key);
                        try { stale.Close(); stale.Dispose(); } catch { }
                    }
                }
            }
        }

        private void HideAllTopRightOverlays()
        {
            foreach (BadgeOverlayForm form in _overlays.Values)
            {
                form.HideOverlay();
            }
        }

        private void ApplyNativeOverlays()
        {
            List<AgyWindowInfo> windows = EnumerateAntigravityWindows();
            if (windows.Count == 0) return;

            string label = BadgeRenderer.FormatLabel(_count, _maxCount);
            StringBuilder keyBuilder = new StringBuilder();
            keyBuilder.Append(label).Append('|')
                .Append(_badgeColor.ToArgb()).Append('|')
                .Append(_style).Append('|')
                .Append((int)Math.Round(_opacity * 100f));
            for (int i = 0; i < windows.Count; i++)
            {
                keyBuilder.Append('|').Append(windows[i].Handle.ToInt64());
            }
            string nativeKey = keyBuilder.ToString();
            if (nativeKey == _lastNativeOverlayKey)
            {
                return;
            }

            ITaskbarList4 taskbar = null;
            IntPtr hIcon = IntPtr.Zero;
            try
            {
                taskbar = (ITaskbarList4)new TaskbarList();
                int hr = taskbar.HrInit();
                if (hr != 0) Marshal.ThrowExceptionForHR(hr);

                hIcon = BadgeRenderer.CreateNativeOverlayHicon(label, _badgeColor, _style, _opacity);
                foreach (AgyWindowInfo w in windows)
                {
                    taskbar.SetOverlayIcon(w.Handle, hIcon, "Unread Antigravity notifications: " + _count);
                    _nativeOverlayHandles.Add(w.Handle);
                }
                _lastNativeOverlayKey = nativeKey;
            }
            catch (Exception ex)
            {
                EmitError("native_overlay_error", ex.Message);
            }
            finally
            {
                if (hIcon != IntPtr.Zero) NativeMethods.DestroyIcon(hIcon);
                if (taskbar != null) Marshal.FinalReleaseComObject(taskbar);
            }
        }

        private void ClearAllNativeOverlays()
        {
            _lastNativeOverlayKey = "";
            if (_nativeOverlayHandles.Count == 0) return;

            HashSet<IntPtr> handles = new HashSet<IntPtr>(_nativeOverlayHandles);
            _nativeOverlayHandles.Clear();

            ITaskbarList4 taskbar = null;
            try
            {
                taskbar = (ITaskbarList4)new TaskbarList();
                int hr = taskbar.HrInit();
                if (hr != 0) return;

                foreach (IntPtr hwnd in handles)
                {
                    try { taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, ""); } catch { }
                }
            }
            catch { }
            finally
            {
                if (taskbar != null) Marshal.FinalReleaseComObject(taskbar);
            }
        }

        private bool EmitWindowState(bool force)
        {
            List<AgyWindowInfo> windows = EnumerateAntigravityWindows();
            IntPtr fg = NativeMethods.GetForegroundWindow();
            bool agyFocused = false;
            string fgTitle = "";
            IntPtr fgAgy = IntPtr.Zero;

            foreach (AgyWindowInfo w in windows)
            {
                if (w.Handle == fg)
                {
                    agyFocused = true;
                    fgTitle = w.Title;
                    fgAgy = w.Handle;
                    break;
                }
            }

            _foregroundAgyHwnd = fgAgy;

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "window_state";
            payload["agyRunning"] = windows.Count > 0;
            payload["focused"] = agyFocused;
            payload["foregroundTitle"] = (_clearMode == "active-conversation" && agyFocused) ? fgTitle : "";
            payload["windowCount"] = windows.Count;

            string serialized = _json.Serialize(payload);
            if (force || serialized != _lastWindowStateJson)
            {
                _lastWindowStateJson = serialized;
                EmitLine(serialized);
            }
            return agyFocused;
        }

        private void EmitAction(string action, string source, string key, object value)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "action";
            payload["action"] = action;
            payload["source"] = source;
            if (!string.IsNullOrEmpty(key))
            {
                payload["key"] = key;
                payload["value"] = value;
            }
            EmitLine(_json.Serialize(payload));
        }

        private void EmitApplied()
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "applied";
            payload["count"] = _count;
            payload["mode"] = _mode;
            payload["style"] = _style;
            payload["matchedButtons"] = _lastPlacements.Count;
            EmitLine(_json.Serialize(payload));
        }

        private void EmitError(string code, string message)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "error";
            payload["code"] = code;
            payload["message"] = message;
            EmitLine(_json.Serialize(payload));
        }

        private void EmitLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            lock (_writeLock)
            {
                if (_writeClosing) return;
                if (_writeQueue.Count >= MaxWriteQueueSize)
                {
                    _writeQueue.Dequeue();
                }
                _writeQueue.Enqueue(line);
                Monitor.Pulse(_writeLock);
            }
        }

        private void WriteOutputLoop()
        {
            while (true)
            {
                string line = null;
                lock (_writeLock)
                {
                    while (_writeQueue.Count == 0 && !_writeClosing)
                    {
                        Monitor.Wait(_writeLock);
                    }
                    if (_writeQueue.Count == 0 && _writeClosing)
                    {
                        return;
                    }
                    line = _writeQueue.Dequeue();
                }

                try
                {
                    StreamWriter writer = _outputWriter;
                    if (writer == null) return;
                    writer.WriteLine(line);
                    writer.Flush();
                }
                catch
                {
                    BeginInvokeSafe(Shutdown);
                    return;
                }
            }
        }

        private void DisposePipeTransport()
        {
            lock (_writeLock)
            {
                _writeClosing = true;
                _writeQueue.Clear();
                Monitor.PulseAll(_writeLock);
            }
            if (_outputWriter != null)
            {
                try { _outputWriter.Dispose(); } catch { }
                _outputWriter = null;
            }
            if (_inputReader != null)
            {
                try { _inputReader.Dispose(); } catch { }
                _inputReader = null;
            }
            if (_pipeClient != null)
            {
                try { _pipeClient.Dispose(); } catch { }
                _pipeClient = null;
            }
        }

        private void BeginInvokeSafe(MethodInvoker action)
        {
            try
            {
                if (!_marshaler.IsDisposed && _marshaler.IsHandleCreated)
                {
                    _marshaler.BeginInvoke(action);
                }
            }
            catch { }
        }

        private void Shutdown()
        {
            if (_exiting) return;
            _exiting = true;

            try { if (_focusTimer != null) { _focusTimer.Stop(); _focusTimer.Dispose(); } } catch { }
            try { if (_uiaTimer != null) { _uiaTimer.Stop(); _uiaTimer.Dispose(); } } catch { }
            try { if (_zOrderTimer != null) { _zOrderTimer.Stop(); _zOrderTimer.Dispose(); } } catch { }
            try { if (_zOrderBurstTimer != null) { _zOrderBurstTimer.Stop(); _zOrderBurstTimer.Dispose(); } } catch { }

            if (_hookForeground != IntPtr.Zero) { try { NativeMethods.UnhookWinEvent(_hookForeground); } catch { } _hookForeground = IntPtr.Zero; }
            if (_hookCapture != IntPtr.Zero) { try { NativeMethods.UnhookWinEvent(_hookCapture); } catch { } _hookCapture = IntPtr.Zero; }
            if (_hookSwitchMin != IntPtr.Zero) { try { NativeMethods.UnhookWinEvent(_hookSwitchMin); } catch { } _hookSwitchMin = IntPtr.Zero; }

            try { _clearPill.HidePill(); _clearPill.Close(); _clearPill.Dispose(); } catch { }

            if (_trayIcon != null)
            {
                try { _trayIcon.Visible = false; _trayIcon.Dispose(); } catch { }
                _trayIcon = null;
            }
            if (_trayMenu != null)
            {
                try { _trayMenu.Dispose(); } catch { }
                _trayMenu = null;
            }
            if (_menuFontRegular != null)
            {
                try { _menuFontRegular.Dispose(); } catch { }
                _menuFontRegular = null;
            }
            if (_menuFontBold != null)
            {
                try { _menuFontBold.Dispose(); } catch { }
                _menuFontBold = null;
            }
            if (_currentTrayIcon != null)
            {
                try { _currentTrayIcon.Dispose(); } catch { }
                _currentTrayIcon = null;
            }

            HideAllTopRightOverlays();
            foreach (BadgeOverlayForm form in _overlays.Values)
            {
                try { form.Close(); form.Dispose(); } catch { }
            }
            _overlays.Clear();
            ClearAllNativeOverlays();
            DisposePipeTransport();

            ExitThread();
        }

        public static List<AgyWindowInfo> EnumerateAntigravityWindows()
        {
            HashSet<int> agyPids = new HashSet<int>();
            try
            {
                Process[] procs = Process.GetProcessesByName("Antigravity");
                for (int i = 0; i < procs.Length; i++)
                {
                    agyPids.Add(procs[i].Id);
                    procs[i].Dispose();
                }
            }
            catch
            {
                return new List<AgyWindowInfo>();
            }

            List<AgyWindowInfo> result = new List<AgyWindowInfo>();
            if (agyPids.Count == 0) return result;

            NativeMethods.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!NativeMethods.IsWindowVisible(hwnd)) return true;

                uint pid;
                NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
                if (!agyPids.Contains(unchecked((int)pid))) return true;

                StringBuilder cls = new StringBuilder(128);
                NativeMethods.GetClassName(hwnd, cls, cls.Capacity);
                if (!string.Equals(cls.ToString(), "Chrome_WidgetWin_1", StringComparison.Ordinal))
                {
                    return true;
                }

                int titleLen = NativeMethods.GetWindowTextLength(hwnd);
                if (titleLen <= 0) return true;

                StringBuilder title = new StringBuilder(titleLen + 1);
                NativeMethods.GetWindowText(hwnd, title, title.Capacity);
                result.Add(new AgyWindowInfo
                {
                    Handle = hwnd,
                    ProcessId = unchecked((int)pid),
                    Title = title.ToString()
                });
                return true;
            }, IntPtr.Zero);

            return result;
        }

        public static List<ButtonPlacement> FindAntigravityTaskbarButtons()
        {
            List<IntPtr> trays = new List<IntPtr>();
            NativeMethods.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!NativeMethods.IsWindowVisible(hwnd)) return true;
                StringBuilder cls = new StringBuilder(64);
                NativeMethods.GetClassName(hwnd, cls, cls.Capacity);
                string c = cls.ToString();
                if (c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd")
                {
                    trays.Add(hwnd);
                }
                return true;
            }, IntPtr.Zero);

            List<ButtonPlacement> placements = new List<ButtonPlacement>();
            Condition buttonCond = new PropertyCondition(
                AutomationElement.ControlTypeProperty,
                ControlType.Button
            );
            Condition appIdCond = new AndCondition(
                buttonCond,
                new PropertyCondition(
                    AutomationElement.AutomationIdProperty,
                    "Appid: electron.app.Antigravity"
                )
            );

            foreach (IntPtr tray in trays)
            {
                try
                {
                    RECT trayRect;
                    if (!NativeMethods.GetWindowRect(tray, out trayRect)) continue;
                    if (trayRect.Width <= 0 || trayRect.Height <= 0) continue;

                    IntPtr mon = NativeMethods.MonitorFromWindow(tray, NativeMethods.MONITOR_DEFAULTTONEAREST);
                    MONITORINFO mi = new MONITORINFO();
                    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                    bool hasMon = NativeMethods.GetMonitorInfo(mon, ref mi);

                    if (hasMon)
                    {
                        bool intersects =
                            trayRect.Right > mi.rcMonitor.Left + 4 &&
                            trayRect.Left < mi.rcMonitor.Right - 4 &&
                            trayRect.Bottom > mi.rcMonitor.Top + 4 &&
                            trayRect.Top < mi.rcMonitor.Bottom - 4;
                        if (!intersects) continue;
                    }

                    bool fullscreen = hasMon && IsMonitorCoveredByFullscreen(mon, mi.rcMonitor);

                    AutomationElement root = AutomationElement.FromHandle(tray);
                    if (root == null) continue;

                    AutomationElement target = root.FindFirst(TreeScope.Descendants, appIdCond);
                    if (target == null)
                    {
                        AutomationElementCollection buttons = root.FindAll(TreeScope.Descendants, buttonCond);
                        for (int i = 0; i < buttons.Count; i++)
                        {
                            AutomationElement b = buttons[i];
                            string name = "";
                            string aid = "";
                            try
                            {
                                name = b.Current.Name ?? "";
                                aid = b.Current.AutomationId ?? "";
                            }
                            catch { continue; }

                            if (aid.IndexOf("Antigravity", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                name.IndexOf("Antigravity", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                target = b;
                                break;
                            }
                        }
                    }

                    if (target == null) continue;

                    bool offscreen = false;
                    Rect rect = Rect.Empty;
                    try
                    {
                        offscreen = target.Current.IsOffscreen;
                        rect = target.Current.BoundingRectangle;
                    }
                    catch { continue; }

                    if (offscreen || rect.IsEmpty || double.IsNaN(rect.Left) || rect.Width < 10 || rect.Height < 10)
                    {
                        continue;
                    }

                    placements.Add(new ButtonPlacement
                    {
                        TrayHandle = tray,
                        Left = (int)Math.Round(rect.Left),
                        Top = (int)Math.Round(rect.Top),
                        Width = (int)Math.Round(rect.Width),
                        Height = (int)Math.Round(rect.Height),
                        CoveredByFullscreen = fullscreen
                    });
                }
                catch { }
            }

            return placements;
        }

        private static bool IsMonitorCoveredByFullscreen(IntPtr monitorHandle, RECT monitorRect)
        {
            IntPtr fg = NativeMethods.GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;

            StringBuilder cls = new StringBuilder(128);
            NativeMethods.GetClassName(fg, cls, cls.Capacity);
            string c = cls.ToString();
            if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd")
            {
                return false;
            }

            IntPtr fgMon = NativeMethods.MonitorFromWindow(fg, NativeMethods.MONITOR_DEFAULTTONEAREST);
            if (fgMon != monitorHandle) return false;

            RECT fgRect;
            if (!NativeMethods.GetWindowRect(fg, out fgRect)) return false;

            return fgRect.Left <= monitorRect.Left &&
                   fgRect.Top <= monitorRect.Top &&
                   fgRect.Right >= monitorRect.Right &&
                   fgRect.Bottom >= monitorRect.Bottom;
        }
    }

    internal static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            EnablePerMonitorDpiV2();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            int parentPid = 0;
            string pipeName = "";
            string tokenFile = "";
            if (args != null && args.Length > 0)
            {
                if (args[0] == "--probe")
                {
                    return RunProbe();
                }
                if (args[0] == "--render-preview" && args.Length >= 2)
                {
                    string exePath = args.Length >= 3 ? args[2] : "";
                    return RenderPreviewSheet(args[1], exePath);
                }
                for (int i = 0; i < args.Length - 1; i++)
                {
                    if (args[i] == "--parent-pid")
                    {
                        int.TryParse(args[i + 1], out parentPid);
                    }
                    else if (args[i] == "--pipe")
                    {
                        pipeName = args[i + 1] ?? "";
                    }
                    else if (args[i] == "--token-file")
                    {
                        tokenFile = args[i + 1] ?? "";
                    }
                }
            }

            Application.Run(new HostContext(parentPid, pipeName, tokenFile));
            return 0;
        }

        private static void EnablePerMonitorDpiV2()
        {
            try
            {
                if (!NativeMethods.SetProcessDpiAwarenessContext(NativeMethods.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    NativeMethods.SetProcessDPIAware();
                }
            }
            catch
            {
                try { NativeMethods.SetProcessDPIAware(); } catch { }
            }
        }

        private static int RunProbe()
        {
            JavaScriptSerializer json = new JavaScriptSerializer();
            bool taskbarComOk = false;
            ITaskbarList4 taskbar = null;
            try
            {
                taskbar = (ITaskbarList4)new TaskbarList();
                taskbarComOk = (taskbar.HrInit() == 0);
            }
            catch
            {
                taskbarComOk = false;
            }
            finally
            {
                if (taskbar != null) Marshal.FinalReleaseComObject(taskbar);
            }

            List<AgyWindowInfo> windows = HostContext.EnumerateAntigravityWindows();
            List<ButtonPlacement> buttons = new List<ButtonPlacement>();
            Thread uiaThread = new Thread(delegate()
            {
                try { buttons = HostContext.FindAntigravityTaskbarButtons(); } catch { }
            });
            uiaThread.SetApartmentState(ApartmentState.MTA);
            uiaThread.IsBackground = true;
            uiaThread.Start();
            uiaThread.Join(5000);

            List<Dictionary<string, object>> btnList = new List<Dictionary<string, object>>();
            foreach (ButtonPlacement b in buttons)
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["trayHandle"] = b.TrayHandle.ToInt64();
                d["left"] = b.Left;
                d["top"] = b.Top;
                d["width"] = b.Width;
                d["height"] = b.Height;
                d["coveredByFullscreen"] = b.CoveredByFullscreen;
                btnList.Add(d);
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["uiAccess"] = NativeMethods.HasUiAccessToken();
            result["taskbarComOk"] = taskbarComOk;
            result["lightTaskbar"] = BadgeRenderer.IsLightTaskbar();
            result["antigravityWindows"] = windows.Count;
            result["taskbarButtons"] = btnList;

            using (StreamWriter stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 4096, true))
            {
                stdout.WriteLine(json.Serialize(result));
                stdout.Flush();
            }
            return 0;
        }

        private static int RenderPreviewSheet(string outPath, string exePath)
        {
            Color blue = Color.FromArgb(255, 66, 133, 244);
            int w = 520;
            int h = 210;
            using (Bitmap canvas = new Bitmap(w, h, PixelFormat.Format32bppArgb))
            using (Graphics g = Graphics.FromImage(canvas))
            {
                g.Clear(Color.FromArgb(255, 22, 23, 28));
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

                using (Font f = new Font("Segoe UI", 12f, System.Drawing.FontStyle.Regular, GraphicsUnit.Pixel))
                using (Brush tb = new SolidBrush(Color.FromArgb(220, 210, 216, 228)))
                {
                    g.DrawString("Tray Icons (Idle / 3 / 12)", f, tb, 20, 14);
                    using (Bitmap t0 = BadgeRenderer.RenderTrayBitmap(0, 99, blue, "accent", 0.5f))
                    using (Bitmap t3 = BadgeRenderer.RenderTrayBitmap(3, 99, blue, "accent", 0.5f))
                    using (Bitmap t12 = BadgeRenderer.RenderTrayBitmap(12, 99, blue, "accent", 0.5f))
                    {
                        g.DrawImage(t0, 24, 38, 32, 32);
                        g.DrawImage(t3, 72, 38, 32, 32);
                        g.DrawImage(t12, 120, 38, 32, 32);
                    }

                    g.DrawString("Floating Glass Clear Pill (1.25x Normal / Hover / 99+)", f, tb, 20, 92);
                    using (Bitmap p1 = BadgeRenderer.RenderClearPill("3", 1.25, 0.5f, false, false))
                    using (Bitmap p2 = BadgeRenderer.RenderClearPill("3", 1.25, 0.5f, true, false))
                    using (Bitmap p3 = BadgeRenderer.RenderClearPill("99+", 1.25, 0.5f, false, false))
                    {
                        g.DrawImage(p1, 20, 120);
                        g.DrawImage(p2, 20 + p1.Width + 20, 120);
                        g.DrawImage(p3, 20 + p1.Width + 20 + p2.Width + 20, 120);
                    }
                }

                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath)));
                canvas.Save(outPath, ImageFormat.Png);
            }
            return 0;
        }
    }
}
