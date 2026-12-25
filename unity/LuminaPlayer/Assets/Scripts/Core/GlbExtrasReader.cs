using System;
using System.Text;

namespace Lumina.Core
{
    /// <summary>
    /// Reads custom Web Premiere extras embedded inside stage.glb JSON chunk
    /// (scenes[0].extras.rings: 2048x4 half-float skyline heightfield).
    /// </summary>
    public static class GlbExtrasReader
    {
        public static ushort[] ExtractSkylineRings(byte[] glbBytes)
        {
            if (glbBytes == null || glbBytes.Length < 28) return null;
            // Magic "glTF" = 0x46546C67
            if (BitConverter.ToUInt32(glbBytes, 0) != 0x46546C67u) return null;
            int jsonLen = (int)BitConverter.ToUInt32(glbBytes, 12);
            if (jsonLen <= 0 || 20 + jsonLen > glbBytes.Length) return null;

            string json = Encoding.UTF8.GetString(glbBytes, 20, jsonLen);
            int keyIdx = json.IndexOf("\"rings\"", StringComparison.Ordinal);
            if (keyIdx < 0) return null;
            int colon = json.IndexOf(':', keyIdx + 7);
            if (colon < 0) return null;
            int q1 = json.IndexOf('"', colon + 1);
            if (q1 < 0) return null;
            int q2 = json.IndexOf('"', q1 + 1);
            if (q2 <= q1) return null;

            string b64 = json.Substring(q1 + 1, q2 - q1 - 1);
            byte[] raw = Convert.FromBase64String(b64);
            if (raw.Length != 8192 * 2) return null;

            var rings = new ushort[8192];
            Buffer.BlockCopy(raw, 0, rings, 0, raw.Length);
            return rings;
        }
    }
}
