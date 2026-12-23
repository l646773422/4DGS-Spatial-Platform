package org.lumina.offline;

import java.io.EOFException;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.WritableByteChannel;
import java.security.MessageDigest;
import java.util.List;

final class LogicalFile {
    static final int BUFFER = 64 * 1024;

    static final class Blob {
        final FileChannel channel;
        final long base, size;

        Blob(FileChannel channel, long base, long size) throws IOException {
            if (base < 0 || size <= 0 || base > channel.size() - size)
                throw new IOException("Invalid physical extent");
            this.channel = channel;
            this.base = base;
            this.size = size;
        }
    }

    static final class Span {
        final Blob blob;
        final long start, end, position;

        Span(Blob blob, long start, long length, long offset) {
            if (blob == null || start < 0 || length <= 0 || offset < 0 || offset > blob.size - length)
                throw new IllegalArgumentException("Invalid span");
            this.blob = blob;
            this.start = start;
            end = Math.addExact(start, length);
            position = blob.base + offset;
        }
    }

    interface Progress {
        void sent(long bytes, boolean fallback);
    }

    final long size;
    final String mime, etag;
    private final Span[] spans;

    LogicalFile(long size, String mime, String sha256, List<Span> parts) {
        if (size <= 0 || size > 9007199254740991L || !sha256.matches("[0-9a-f]{64}")
                || !mime.matches("[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+"))
            throw new IllegalArgumentException("Invalid file metadata");
        this.size = size;
        this.mime = mime;
        this.etag = "\"" + sha256 + "\"";
        spans = parts.toArray(new Span[0]);
        long next = 0;
        for (Span span : spans) {
            if (span.start != next) throw new IllegalArgumentException("Gap or overlap");
            next = span.end;
        }
        if (next != size) throw new IllegalArgumentException("Invalid file length");
    }

    private int first(long from) {
        int low = 0, high = spans.length;
        while (low < high) {
            int mid = (low + high) >>> 1;
            if (spans[mid].end <= from) low = mid + 1;
            else high = mid;
        }
        return low;
    }

    private static int read(FileChannel channel, ByteBuffer buffer, long position, long count) throws IOException {
        buffer.clear();
        buffer.limit((int) Math.min(buffer.capacity(), count));
        int n = channel.read(buffer, position);
        if (n <= 0) throw new EOFException();
        buffer.flip();
        return n;
    }

    void digest(MessageDigest digest, ByteBuffer buffer) throws IOException {
        for (Span span : spans) {
            long count = span.end - span.start;
            for (long at = 0; at < count;) {
                at += read(span.blob.channel, buffer, span.position + at, count - at);
                digest.update(buffer);
            }
        }
    }

    void transfer(long from, long to, WritableByteChannel target, Progress progress) throws IOException {
        if (from < 0 || from >= to || to > size) throw new IllegalArgumentException("Invalid range");
        ByteBuffer buffer = null;
        for (int i = first(from); from < to; i++) {
            Span span = spans[i];
            long end = Math.min(to, span.end);
            FileChannel channel = span.blob.channel;
            while (from < end) {
                long pos = span.position + (from - span.start);
                long n = 0;
                if (buffer == null) {
                    try {
                        n = channel.transferTo(pos, Math.min(end - from, 1024 * 1024), target);
                    } catch (UnsupportedOperationException unsupported) {
                        // Some Android file systems cannot transfer directly to a socket.
                    }
                }
                if (n == 0) {
                    if (buffer == null) buffer = ByteBuffer.allocate(BUFFER);
                    n = read(channel, buffer, pos, end - from);
                    while (buffer.hasRemaining()) {
                        if (target.write(buffer) <= 0) throw new IOException("Socket stalled");
                    }
                }
                from += n;
                progress.sent(n, buffer != null);
            }
        }
    }
}
