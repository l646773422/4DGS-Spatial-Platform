package org.lumina.offline;

import java.io.BufferedInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class HttpRequest {
    private static final Pattern RANGE = Pattern.compile("bytes=([0-9]*)-([0-9]*)");
    static final String SECURITY =
            "Connection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n" +
            "Referrer-Policy: no-referrer\r\nCross-Origin-Resource-Policy: same-origin\r\n" +
            "Permissions-Policy: xr-spatial-tracking=(self), camera=(self), microphone=()\r\n";
    private static final String PAGE_POLICY =
            "Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
            "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; " +
            "connect-src 'self' blob: data:; media-src 'self' blob: data:; " +
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'\r\n";
    private static final String BASIS_POLICY =
            "Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-eval'; " +
            "connect-src 'none'; worker-src 'none'; frame-ancestors 'none'\r\n";

    private final String method, target;
    private final BufferedInputStream in;
    private boolean partial;
    boolean partial() { return partial; }
    private final Map<String, String> headers = new HashMap<>();

    HttpRequest(InputStream source) throws IOException {
        in = new BufferedInputStream(source);
        byte[] bytes = new byte[16384];
        int length = 0;
        while (true) {
            int c = in.read();
            if (c < 0) throw new EOFException();
            if (length == bytes.length || c > 126 || (c < 32 && c != 13 && c != 10))
                throw new IllegalArgumentException("Invalid request");
            bytes[length++] = (byte) c;
            if (length >= 4 && c == 10 && bytes[length-2] == 13
                    && bytes[length-3] == 10 && bytes[length-4] == 13) break;
        }
        String[] lines = new String(bytes, 0, length, StandardCharsets.US_ASCII).split("\r\n");
        if (lines.length == 0) throw new IllegalArgumentException("Empty request");
        String[] request = lines[0].split(" ", -1);
        if (request.length != 3 || !"HTTP/1.1".equals(request[2]) || lines.length > 96)
            throw new IllegalArgumentException("Invalid request line");
        method = request[0];
        target = request[1];
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon <= 0 || !lines[i].substring(0, colon).matches("[a-zA-Z0-9_-]+")
                    || lines[i].indexOf('\r') >= 0 || lines[i].indexOf('\n') >= 0)
                throw new IllegalArgumentException("Invalid header");
            String field = lines[i].substring(0, colon).toLowerCase(Locale.ROOT);
            if (headers.put(field, lines[i].substring(colon+1).trim()) != null)
                throw new IllegalArgumentException("Duplicate header");
        }
    }

    static void respond(SocketChannel client, String status, long length, String fields) throws IOException {
        String header = "HTTP/1.1 " + status + "\r\n" + SECURITY + fields
                + "Content-Length: " + length + "\r\n\r\n";
        ByteBuffer bytes = StandardCharsets.US_ASCII.encode(header);
        while (bytes.hasRemaining()) if (client.write(bytes) <= 0) throw new EOFException();
    }

    private String path(String prefix) {
        if (!target.startsWith(prefix)) return null;
        String[] parts = target.substring(prefix.length()).split("\\?", 2);
        String path = parts[0];
        if (!safePath(path) || (parts.length == 2 && (path.startsWith("/ar/content/local-media/")
                || !parts[1].matches("[a-zA-Z0-9_=&.~-]*")))) return null;
        if (parts.length == 2 && (path.endsWith("/") || path.endsWith(".html"))) {
            if (!path.equals("/ar/xr/premiere.html")) return null;
            for (String option : parts[1].split("&", -1))
                if (!option.matches("profile=v2|all=1|show=[a-z0-9][a-z0-9-]{0,63}|xrQuality=clear|reflection=auto"))
                    return null;
        }
        return path.endsWith("/") ? path + "index.html" : path;
    }

    static boolean safePath(String path) {
        return path.matches("/[a-zA-Z0-9._~/-]+") && !path.contains("//") && !path.contains("/.");
    }

    private boolean sameOrigin(String host) {
        String site = headers.get("sec-fetch-site");
        return host.equals(headers.get("host"))
                && (!headers.containsKey("origin") || ("http://" + host).equals(headers.get("origin")))
                && (site == null || site.equals("none") || site.equals("same-origin"));
    }

    private boolean notModified(String tag) {
        String conditions = headers.get("if-none-match");
        if (conditions == null) return false;
        if (conditions.equals("*")) return true;
        for (String part : conditions.split(",")) {
            String test = part.trim();
            if (tag.equals(test) || ("W/" + tag).equals(test)) return true;
        }
        return false;
    }

    private static long[] bounds(String range, long size) {
        Matcher match = RANGE.matcher(range);
        if (!match.matches()) throw new IllegalArgumentException("Invalid range");
        String left = match.group(1), right = match.group(2);
        long start, end;
        if (left.isEmpty()) {
            start = Math.max(0, size - Long.parseLong(right));
            end = size;
        } else {
            start = Long.parseLong(left);
            end = right.isEmpty() ? size : Math.min(size - 1, Long.parseLong(right)) + 1;
        }
        if (start >= end) throw new IllegalArgumentException("Unsatisfiable range");
        return new long[] {start, end};
    }

    private String[] splitTarget(String prefix) {
        if (!target.startsWith(prefix)) return null;
        String[] parts = target.substring(prefix.length()).split("\\?", 2);
        String path = parts[0];
        if (!safePath(path)) return null;
        return new String[] {path, parts.length == 2 ? parts[1] : null};
    }

    boolean isDirectorRoute(String prefix) {
        String[] parts = splitTarget(prefix);
        return parts != null && parts[0].startsWith("/api/director/");
    }

    boolean isDirectorSse(String prefix, DirectorRelay relay) {
        if (relay == null) return false;
        String[] parts = splitTarget(prefix);
        return parts != null && relay.isSsePath(parts[0]);
    }

    private byte[] readBody(int limit) throws IOException {
        String raw = headers.get("content-length");
        if (raw == null) return new byte[0];
        if (!raw.matches("[0-9]{1,6}")) throw new IllegalArgumentException("Invalid content-length");
        int length = Integer.parseInt(raw);
        if (length > limit) throw new IllegalArgumentException("Body too large");
        byte[] out = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(out, offset, length - offset);
            if (n < 0) throw new EOFException();
            offset += n;
        }
        return out;
    }

    boolean serveDirector(SocketChannel client, String host, String prefix, DirectorRelay relay,
                          Runnable touchActivity) throws IOException {
        if (!sameOrigin(host) || headers.containsKey("transfer-encoding")) {
            respond(client, "403 Forbidden", 0, "");
            return false;
        }
        String[] parts = splitTarget(prefix);
        if (parts == null || !parts[0].startsWith("/api/director/")) {
            respond(client, "404 Not Found", 0, "");
            return false;
        }
        byte[] body;
        try {
            body = "POST".equals(method) ? readBody(16384) : new byte[0];
        } catch (IllegalArgumentException invalid) {
            respond(client, "413 Payload Too Large", 0, "");
            return false;
        }
        return relay.handle(client, method, parts[0], parts[1], headers, body, touchActivity);
    }

    boolean serve(SocketChannel client, String host, String prefix, Map<String, LogicalFile> files,
                  LogicalFile.Progress progress, boolean directorRelay) throws IOException {
        boolean head = method.equals("HEAD");
        if (!head && !method.equals("GET")) {
            respond(client, "405 Method Not Allowed", 0, "Allow: GET, HEAD\r\n");
            return false;
        }
        if (!sameOrigin(host) || headers.containsKey("transfer-encoding")
                || !"0".equals(headers.getOrDefault("content-length", "0"))) {
            respond(client, "403 Forbidden", 0, "");
            return false;
        }
        String path = path(prefix);
        LogicalFile file = path == null ? null : files.get(path);
        if (file == null) {
            respond(client, "404 Not Found", 0, "");
            return false;
        }
        String fields = "Content-Type: " + file.mime + "\r\nAccept-Ranges: bytes\r\nETag: " + file.etag + "\r\n";
        fields += path.equals("/ar/xr/offline/basis-worker.js") ? BASIS_POLICY : PAGE_POLICY;
        if (path.equals("/ar/content/catalog.json")) {
            fields += "X-Show-Store: 1\r\n";
            if (directorRelay) fields += "X-Director-Hub: 1\r\n";
        }
        if (notModified(file.etag)) {
            respond(client, "304 Not Modified", file.size, fields);
            return true;
        }
        long start = 0, end = file.size;
        String status = "200 OK";
        if (!head && headers.containsKey("range")
                && file.etag.equals(headers.getOrDefault("if-range", file.etag))) {
            long[] range;
            try {
                range = bounds(headers.get("range"), file.size);
            } catch (IllegalArgumentException invalid) {
                respond(client, "416 Range Not Satisfiable", 0,
                        fields + "Content-Range: bytes */" + file.size + "\r\n");
                return false;
            }
            start = range[0];
            end = range[1];
            fields += "Content-Range: bytes " + start + "-" + (end-1) + "/" + file.size + "\r\n";
            status = "206 Partial Content";
            partial = true;
        }
        respond(client, status, end - start, fields);
        if (!head) file.transfer(start, end, client, progress);
        return true;
    }
}
