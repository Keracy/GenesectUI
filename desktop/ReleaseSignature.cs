// Release metadata is signed locally. Only the public key ships in update.json.
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;

class ReleaseSignature {
    static int Main(string[] args) {
        try {
            var csp = new CspParameters(24) { Flags = CspProviderFlags.CreateEphemeralKey };
            using (var rsa = new RSACryptoServiceProvider(3072, csp)) {
                rsa.PersistKeyInCsp = false;
                string op = args[0];
                if (op == "verify") {
                    rsa.FromXmlString(Console.ReadLine());
                    byte[] sig = Convert.FromBase64String(Console.ReadLine());
                    return rsa.KeySize >= 3072 && rsa.VerifyData(Convert.FromBase64String(Console.ReadLine()), "SHA256", sig) ? 0 : 1;
                }
                string path = args[1];
                if (op == "init") {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    var encrypted = ProtectedData.Protect(rsa.ExportCspBlob(true), null, DataProtectionScope.CurrentUser);
                    using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
                        stream.Write(encrypted, 0, encrypted.Length);
                } else {
                    rsa.ImportCspBlob(ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser));
                }
                if (op == "public" || op == "init") Console.Write(rsa.ToXmlString(false));
                else if (op == "sign") Console.Write(Convert.ToBase64String(rsa.SignData(Convert.FromBase64String(Console.ReadLine()), "SHA256")));
                else return 2;
            }
            return 0;
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 2;
        }
    }
}
