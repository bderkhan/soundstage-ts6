# Sets Windows' own display scale (and size) at once, without signing out: set-scale.ps1 <percent> [width height]
# For the deck window checks on a disposable test machine. The scale call is the one the Settings app uses.
param([int]$Percent = 100, [int]$Width = 0, [int]$Height = 0)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class DeckScale {
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint paths, IntPtr path, ref uint modes, IntPtr mode, IntPtr id);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(IntPtr packet);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(IntPtr packet);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int EnumDisplaySettingsW(string device, int mode, IntPtr dev);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsW(IntPtr dev, uint flags);
  static readonly int[] Steps = {100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500};
  static IntPtr Packet(int type, int size, IntPtr path) {
    IntPtr p = Marshal.AllocHGlobal(size);
    for (int i = 0; i < size; i++) Marshal.WriteByte(p, i, 0);
    Marshal.WriteInt32(p, 0, type); Marshal.WriteInt32(p, 4, size);
    Marshal.WriteInt64(p, 8, Marshal.ReadInt64(path, 0)); Marshal.WriteInt32(p, 16, Marshal.ReadInt32(path, 8));
    return p;
  }
  public static string Size(int width, int height) {
    IntPtr d = Marshal.AllocHGlobal(220);
    for (int i = 0; i < 220; i++) Marshal.WriteByte(d, i, 0);
    Marshal.WriteInt16(d, 68, 220);
    if (EnumDisplaySettingsW(null, -1, d) == 0) return "no current mode";
    Marshal.WriteInt32(d, 72, 0x180000); Marshal.WriteInt32(d, 172, width); Marshal.WriteInt32(d, 176, height);
    return "size answer " + ChangeDisplaySettingsW(d, 0);
  }
  public static string Scale(int percent) {
    uint paths, modes;
    int r = GetDisplayConfigBufferSizes(2, out paths, out modes);
    if (r != 0) return "FAILED: buffer sizes " + r;
    IntPtr path = Marshal.AllocHGlobal((int)paths * 72), mode = Marshal.AllocHGlobal((int)modes * 64);
    r = QueryDisplayConfig(2, ref paths, path, ref modes, mode, IntPtr.Zero);
    if (r != 0) return "FAILED: query " + r;
    IntPtr get = Packet(-3, 32, path);
    r = DisplayConfigGetDeviceInfo(get);
    if (r != 0) return "FAILED: reading the scale " + r;
    int least = Marshal.ReadInt32(get, 20), now = Marshal.ReadInt32(get, 24), most = Marshal.ReadInt32(get, 28), at = -least, want = Array.IndexOf(Steps, percent);
    string range = "was " + Steps[at + now] + " %, up to " + Steps[at + most] + " %";
    if (want < 0 || want > at + most) return "FAILED: " + percent + " % is not offered here (" + range + ")";
    IntPtr set = Packet(-4, 24, path);
    Marshal.WriteInt32(set, 20, want - at);
    r = DisplayConfigSetDeviceInfo(set);
    return r != 0 ? "FAILED: setting it " + r : "scale " + percent + " % (" + range + ")";
  }
}
'@
if ($Width) { [DeckScale]::Size($Width, $Height); Start-Sleep -Seconds 1 }
$said = [DeckScale]::Scale($Percent)
$said
Start-Sleep -Seconds 1
if ($said.StartsWith('FAILED')) { exit 1 }
