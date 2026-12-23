package org.lumina.offline;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Collection;

final class MediaImport {
    interface Source {
        InputStream open(String name) throws IOException;
    }

    interface Progress {
        void update(long bytes, long total, int remaining) throws IOException;
    }

    static final class Piece {
        final String name, sha;
        final long size;
        final File file;

        Piece(File directory, String name, String sha, long size) throws IOException {
            if (!name.matches("media-[0-9]{5}\\.bin") || !sha.matches("[a-f0-9]{64}")
                    || size <= 0 || size > 1073741824L) throw new IOException("Invalid media piece");
            this.name = name;
            this.sha = sha;
            this.size = size;
            file = new File(directory, sha + ".bin");
        }
    }

    static void copy(Collection<Piece> pieces, Source source, Progress progress) throws IOException {
        long total = 0, done = 0;
        for (Piece piece : pieces) total = Math.addExact(total, piece.size);
        int remaining = pieces.size();
        byte[] buffer = new byte[256 * 1024];
        for (Piece piece : pieces) {
            progress.update(done, total, remaining);
            if (!valid(piece, buffer, progress, done, total, remaining)) {
                File part = new File(piece.file.getPath() + ".part");
                Files.deleteIfExists(part.toPath());
                if (piece.file.getParentFile().getUsableSpace() < piece.size + 32 * 1024 * 1024)
                    throw new IOException("可用空间不足，请至少留出当前分片和 32 MiB 的空间");
                MessageDigest hash = Integrity.sha();
                try {
                    try (InputStream in = source.open(piece.name); FileOutputStream out = new FileOutputStream(part)) {
                        long count = 0;
                        for (int n; (n = in.read(buffer)) != -1;) {
                            if (n <= 0 || n > piece.size - count) throw new IOException("分片长度异常");
                            hash.update(buffer, 0, n);
                            out.write(buffer, 0, n);
                            count += n;
                            progress.update(done + count, total, remaining);
                        }
                        if (count != piece.size || !Integrity.hex(hash.digest()).equals(piece.sha))
                            throw new IOException("分片校验失败");
                        out.getFD().sync();
                    }
                    Files.move(part.toPath(), piece.file.toPath(), StandardCopyOption.ATOMIC_MOVE,
                            StandardCopyOption.REPLACE_EXISTING);
                } catch (IOException e) {
                    throw new IOException(piece.name + " · " + e.getMessage(), e);
                } finally {
                    Files.deleteIfExists(part.toPath());
                }
            }
            done += piece.size;
            remaining--;
        }
        progress.update(done, total, 0);
    }

    private static boolean valid(Piece piece, byte[] buffer, Progress progress, long done,
                                 long total, int remaining) throws IOException {
        if (!piece.file.isFile() || piece.file.length() != piece.size) return false;
        MessageDigest hash = Integrity.sha();
        try (InputStream in = new FileInputStream(piece.file)) {
            for (int n; (n = in.read(buffer)) > 0;) {
                hash.update(buffer, 0, n);
                progress.update(done, total, remaining);
            }
        }
        return Integrity.hex(hash.digest()).equals(piece.sha);
    }
}
