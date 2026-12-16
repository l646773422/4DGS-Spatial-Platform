"""Create a local test CA and a short-lived LAN certificate; expose only the CA."""
from datetime import datetime, timedelta, timezone
import ipaddress
import json
from pathlib import Path
import plistlib
import socket
import uuid
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

root = Path(__file__).resolve().parents[2]
private = root / ".tls"
public = root / "ar" / "setup"
private.mkdir(exist_ok=True)
public.mkdir(parents=True, exist_ok=True)
now = datetime.now(timezone.utc)
if (private / "ca-key.pem").exists():
    ca_key = serialization.load_pem_private_key((private / "ca-key.pem").read_bytes(), None)
    ca = x509.load_pem_x509_certificate((private / "ca.pem").read_bytes())
else:
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "4DGS LAN Test Root CA")])
    ca = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
          .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=730))
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
          .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False,
              key_encipherment=False, data_encipherment=False, key_agreement=False,
              key_cert_sign=True, crl_sign=True, encipher_only=None, decipher_only=None), critical=True)
          .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), False)
          .sign(ca_key, hashes.SHA256()))
    (private / "ca-key.pem").write_bytes(ca_key.private_bytes(serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    (private / "ca.pem").write_bytes(ca.public_bytes(serialization.Encoding.PEM))

addresses = {"127.0.0.1", "::1"}
for address in socket.gethostbyname_ex(socket.gethostname())[2]:
    if not address.startswith(("169.254.", "127.")):
        addresses.add(address)
names = {"localhost", socket.gethostname().lower()}
key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "4DGS LAN AR Server")])
certificate = (x509.CertificateBuilder().subject_name(subject).issuer_name(ca.subject)
    .public_key(key.public_key()).serial_number(x509.random_serial_number())
    .not_valid_before(now - timedelta(hours=1)).not_valid_after(now + timedelta(days=90))
    .add_extension(x509.BasicConstraints(ca=False, path_length=None), True)
    .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in sorted(names)] +
        [x509.IPAddress(ipaddress.ip_address(a)) for a in sorted(addresses)]), False)
    .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), False)
    .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False,
        key_encipherment=True, data_encipherment=False, key_agreement=False,
        key_cert_sign=False, crl_sign=False, encipher_only=None, decipher_only=None), True)
    .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), False)
    .sign(ca_key, hashes.SHA256()))
(private / "server-key.pem").write_bytes(key.private_bytes(serialization.Encoding.PEM,
    serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
(private / "server.pem").write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
der = ca.public_bytes(serialization.Encoding.DER)
(public / "root-ca.cer").write_bytes(der)
(public / "root-ca.crt").write_bytes(der)
profile_id = "local.4dgs.lan-test-ca"
profile = {"PayloadContent": [{"PayloadCertificateFileName": "4DGS-LAN-Root.cer",
    "PayloadContent": der, "PayloadDescription": "用于本机 4DGS 内网 AR 测试的根证书",
    "PayloadDisplayName": "4DGS LAN Test Root CA", "PayloadIdentifier": profile_id + ".certificate",
    "PayloadType": "com.apple.security.root", "PayloadUUID": str(uuid.uuid5(uuid.NAMESPACE_DNS, profile_id + ".ca")),
    "PayloadVersion": 1}], "PayloadDescription": "安装后需在 设置 > 通用 > 关于本机 > 证书信任设置 开启完全信任。",
    "PayloadDisplayName": "4DGS 内网 AR 测试证书", "PayloadIdentifier": profile_id,
    "PayloadOrganization": "4DGS LAN Test", "PayloadRemovalDisallowed": False,
    "PayloadType": "Configuration", "PayloadUUID": str(uuid.uuid5(uuid.NAMESPACE_DNS, profile_id)), "PayloadVersion": 1}
(public / "ios.mobileconfig").write_bytes(plistlib.dumps(profile))
config = {"addresses": sorted(addresses), "port": 8443,
          "fingerprintSHA256": ca.fingerprint(hashes.SHA256()).hex(":"),
          "thumbprintSHA1": ca.fingerprint(hashes.SHA1()).hex().upper(),
          "serverExpires": certificate.not_valid_after_utc.isoformat()}
(public / "certificate.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
print(json.dumps(config, indent=2))
