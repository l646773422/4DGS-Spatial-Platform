package org.lumina.offline;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;

final class Integrity {
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    static MessageDigest sha() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (GeneralSecurityException e) {
            throw new AssertionError(e);
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(HEX[(value & 255) >>> 4]).append(HEX[value & 15]);
        return result.toString();
    }

    static byte[] bounded(InputStream input, int limit) throws IOException {
        try (InputStream stream = input) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int count; (count = stream.read(buffer)) != -1;) {
                if (count == 0 || count > limit - output.size()) throw new IOException("Metadata too large");
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }

    static void verify(byte[] trustedKey, byte[] bytes, byte[] signature) throws GeneralSecurityException {
        Signature verifier = Signature.getInstance("SHA256withECDSA");
        verifier.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(trustedKey)));
        verifier.update(bytes);
        if (!verifier.verify(signature)) throw new GeneralSecurityException("Invalid content signature");
    }
}
