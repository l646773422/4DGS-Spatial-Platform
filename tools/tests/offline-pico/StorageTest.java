package org.lumina.offline;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.WritableByteChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.List;

public final class StorageTest {
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        byte[] first = {1, 2, 3}, second = {4, 5};
        var a = new MediaImport.Piece(root.toFile(), "media-00001.bin", hash(first), first.length);
        var b = new MediaImport.Piece(root.toFile(), "media-00002.bin", hash(second), second.length);
        var pieces = List.of(a, b);
        MediaImport.Progress keep = (done, total, remaining) -> {};
        for (byte[] bad : new byte[][]{{3, 4}, {4}, {4, 5, 6}}) {
            try {
                MediaImport.copy(pieces, name -> new ByteArrayInputStream(name.equals(a.name) ? first : bad), keep);
                throw new AssertionError("Corrupt media accepted");
            } catch (IOException expected) {
                if (!a.file.exists() || b.file.exists() || Files.exists(Path.of(b.file + ".part")))
                    throw new AssertionError("Partial import published");
            }
        }
        try {
            MediaImport.copy(pieces, name -> new ByteArrayInputStream(second), (done, total, n) -> {
                if (done == total) throw new IOException("Cancelled");
            });
            throw new AssertionError("Cancellation ignored");
        } catch (IOException expected) {
            if (b.file.exists()) throw new AssertionError("Cancelled piece published");
        }
        MediaImport.copy(pieces, name -> {
            if (!name.equals(b.name)) throw new AssertionError("Did not resume");
            return new ByteArrayInputStream(second);
        }, keep);
        Files.write(b.file.toPath(), new byte[]{1, 0});
        MediaImport.copy(pieces, name -> new ByteArrayInputStream(second), keep);
        if (!Arrays.equals(second, Files.readAllBytes(b.file.toPath()))) throw new AssertionError("Did not repair");

        try (FileChannel one = FileChannel.open(a.file.toPath()); FileChannel two = FileChannel.open(b.file.toPath())) {
            var s1 = new LogicalFile.Span(new LogicalFile.Blob(one, 0, 3), 0, 2, 1);
            var s2 = new LogicalFile.Span(new LogicalFile.Blob(two, 0, 2), 2, 2, 0);
            String sha = hash(new byte[]{2, 3, 4, 5});
            var file = new LogicalFile(4, "text/plain", sha, List.of(s1, s2));
            var digest = Integrity.sha();
            file.digest(digest, ByteBuffer.allocate(1));
            if (!sha.equals(Integrity.hex(digest.digest()))) throw new AssertionError("Logical digest");
            ByteBuffer received = ByteBuffer.allocate(4);
            var slow = new WritableByteChannel() {
                private boolean stalled = true;
                public boolean isOpen() { return true; }
                public void close() {}
                public int write(ByteBuffer data) {
                    if (stalled) { stalled = false; return 0; }
                    received.put(data.get());
                    return 1;
                }
            };
            long[] buffered = {0};
            file.transfer(0, 4, slow, (n, fallback) -> { if (fallback) buffered[0] += n; });
            if (buffered[0] != 4 || !hash(received.array()).equals(sha))
                throw new AssertionError("Short-write fallback lost data");
            try {
                new LogicalFile(4, "text/plain", sha, List.of(s1, s1));
                throw new AssertionError("Overlap accepted");
            } catch (IllegalArgumentException expected) {}
        }

        KeyPairGenerator keys = KeyPairGenerator.getInstance("EC");
        keys.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair signer = keys.generateKeyPair();
        Signature sig = Signature.getInstance("SHA256withECDSA");
        sig.initSign(signer.getPrivate());
        sig.update(first);
        byte[] signed = sig.sign();
        Integrity.verify(signer.getPublic().getEncoded(), first, signed);
        try {
            Integrity.verify(signer.getPublic().getEncoded(), second, signed);
            throw new AssertionError("Invalid signature accepted");
        } catch (GeneralSecurityException expected) {}
        System.out.println("PASS: content signature, interruption, resume, same-length corruption, extents and logical SHA-256");
    }

    private static String hash(byte[] data) { return Integrity.hex(Integrity.sha().digest(data)); }
}
