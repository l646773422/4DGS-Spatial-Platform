package org.lumina.offline;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Same-origin loopback relay to an optional LAN LUMINA Director Hub.
 * Strictly allows only RFC1918 private LAN IPv4 (or loopback for tests) HTTP targets
 * and exposes zero cross-origin permissions to the browser page.
 */
final class DirectorRelay implements Closeable {
    static final int DEFAULT_DISCOVERY_PORT = 18765;
    private static final byte[] DISCOVERY_MAGIC = "LUMINA-DIRECTOR-DISCOVER-V1".getBytes(StandardCharsets.US_ASCII);
    private static final Pattern DEVICE_POST = Pattern.compile("^/api/director/devices/(?:register|([A-Za-z0-9_-]{1,80})/(telemetry|ack|rename))$");
    private static final Pattern DEVICE_SSE = Pattern.compile("^/api/director/devices/([A-Za-z0-9_-]{1,80})/commands$");
    private static final Pattern JSON_STRING = Pattern.compile("\"([a-zA-Z0-9_]+)\"\\s*:\\s*(null|true|false|[0-9]+|\"((?:\\\\.|[^\"\\\\])*)\")");

    interface Listener {
        void onConfigChange(String target, boolean manualOnly);
    }

    static final class DiscoveredHost {
        final String url, name;
        DiscoveredHost(String url, String name) { this.url = url; this.name = name; }
    }

    private final int discoveryPort;
    private final Listener listener;
    private final ExecutorService probePool = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "director-probe");
        t.setDaemon(true);
        return t;
    });
    private final Set<HttpURLConnection> activeStreams = ConcurrentHashMap.newKeySet();
    private volatile CountDownLatch initialProbe;
    private volatile String target;
    private volatile boolean manualOnly;
    private volatile boolean closed;
    private volatile List<DiscoveredHost> discovered = Collections.emptyList();

    DirectorRelay(String initialTarget, boolean manualOnly, int discoveryPort, Listener listener) {
        this.target = normalizeTarget(initialTarget);
        this.manualOnly = manualOnly;
        this.discoveryPort = discoveryPort > 0 ? discoveryPort : DEFAULT_DISCOVERY_PORT;
        this.listener = listener;
    }

    String target() { return target; }
    boolean manualOnly() { return manualOnly; }

    static String normalizeTarget(String raw) {
        if (raw == null) return null;
        String text = raw.trim();
        if (text.isEmpty() || text.length() > 128) return null;
        if (!text.startsWith("http://") && !text.startsWith("https://")) text = "http://" + text;
        URI uri;
        try {
            uri = URI.create(text);
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (!"http".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null
                || uri.getQuery() != null || uri.getFragment() != null) return null;
        String path = uri.getPath();
        if (path != null && !path.isEmpty() && !"/".equals(path)) return null;
        String host = uri.getHost();
        if (host == null || !isPrivateLanIpv4(host)) return null;
        int port = uri.getPort();
        if (port == -1) port = 8765;
        if (port < 1 || port > 65535) return null;
        return "http://" + host + ":" + port;
    }

    static boolean isPrivateLanIpv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        int[] o = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!parts[i].matches("[0-9]{1,3}")) return false;
            int v = Integer.parseInt(parts[i]);
            if (v < 0 || v > 255) return false;
            o[i] = v;
        }
        if (o[0] == 10) return true;
        if (o[0] == 172 && o[1] >= 16 && o[1] <= 31) return true;
        if (o[0] == 192 && o[1] == 168) return true;
        return o[0] == 127 && o[1] == 0 && o[2] == 0 && o[3] == 1;
    }

    void probeAsync() {
        if (closed || manualOnly) return;
        CountDownLatch latch = new CountDownLatch(1);
        initialProbe = latch;
        probePool.execute(() -> {
            try {
                if (closed || manualOnly) return;
                String current = target;
                if (current != null && ping(current, 1200)) return;
                List<DiscoveredHost> found = discover(500);
                discovered = found;
                if (closed || manualOnly) return;
                if (current != null && !ping(current, 800)) {
                    if (!found.isEmpty() && ping(found.get(0).url, 1200)) {
                        setTarget(found.get(0).url, false);
                    } else {
                        target = null;
                    }
                } else if (current == null && !found.isEmpty() && ping(found.get(0).url, 1200)) {
                    setTarget(found.get(0).url, false);
                }
            } finally {
                latch.countDown();
            }
        });
    }

    private void awaitInitialProbe() {
        CountDownLatch latch = initialProbe;
        if (latch == null) return;
        try {
            latch.await(900, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private void setTarget(String next, boolean nextManual) {
        String prev = target;
        boolean prevManual = manualOnly;
        target = next;
        manualOnly = nextManual;
        if (next == null || !next.equals(prev)) closeStreams();
        if (listener != null && (prevManual != nextManual || (next == null ? prev != null : !next.equals(prev)))) {
            listener.onConfigChange(next, nextManual);
        }
    }

    static boolean ping(String baseUrl, int timeoutMs) {
        if (baseUrl == null) return false;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(baseUrl + "/api/director/ping").openConnection(Proxy.NO_PROXY);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() != 200) return false;
            byte[] body = readBounded(conn.getInputStream(), 2048);
            String text = new String(body, StandardCharsets.UTF_8);
            return text.contains("\"lumina-director\"");
        } catch (IOException e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    List<DiscoveredHost> discover(int timeoutMs) {
        Map<String, DiscoveredHost> found = new LinkedHashMap<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            socket.setSoTimeout(Math.max(150, Math.min(timeoutMs, 1500)));
            List<InetAddress> targets = new ArrayList<>();
            targets.add(InetAddress.getByName("255.255.255.255"));
            targets.add(InetAddress.getByName("127.0.0.1"));
            try {
                Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
                while (ifaces != null && ifaces.hasMoreElements()) {
                    NetworkInterface ni = ifaces.nextElement();
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                        InetAddress bcast = ia.getBroadcast();
                        if (bcast instanceof Inet4Address && !targets.contains(bcast)) targets.add(bcast);
                    }
                }
            } catch (IOException ignored) {}
            for (InetAddress addr : targets) {
                try {
                    socket.send(new DatagramPacket(DISCOVERY_MAGIC, DISCOVERY_MAGIC.length, addr, discoveryPort));
                } catch (IOException ignored) {}
            }
            long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
            byte[] buf = new byte[512];
            while (System.nanoTime() < deadline) {
                int remaining = (int) Math.max(20, (deadline - System.nanoTime()) / 1_000_000L);
                socket.setSoTimeout(remaining);
                DatagramPacket reply = new DatagramPacket(buf, buf.length);
                try {
                    socket.receive(reply);
                } catch (SocketTimeoutException done) {
                    break;
                }
                String senderIp = reply.getAddress().getHostAddress();
                if (!isPrivateLanIpv4(senderIp)) continue;
                String json = new String(reply.getData(), reply.getOffset(), reply.getLength(), StandardCharsets.UTF_8);
                Map<String, String> fields = parseFlatJson(json);
                if (!"lumina-director".equals(fields.get("service"))) continue;
                String portText = fields.get("port");
                if (portText == null || !portText.matches("[0-9]{1,5}")) continue;
                String url = normalizeTarget("http://" + senderIp + ":" + portText);
                if (url == null) continue;
                String name = fields.getOrDefault("name", senderIp);
                found.putIfAbsent(url, new DiscoveredHost(url, name));
            }
        } catch (IOException ignored) {}
        return new ArrayList<>(found.values());
    }

    boolean isSsePath(String path) {
        return path != null && DEVICE_SSE.matcher(path).matches();
    }

    boolean handle(SocketChannel client, String method, String path, String query,
                   Map<String, String> headers, byte[] body, Runnable touchActivity) throws IOException {
        if ("/api/director/status".equals(path)) {
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                sendJson(client, "405 Method Not Allowed", "{\"error\":\"Method not allowed\"}", false);
                return false;
            }
            awaitInitialProbe();
            if (query != null && query.contains("probe=1")) {
                List<DiscoveredHost> found = discover(500);
                discovered = found;
                if (!manualOnly && (target == null || !ping(target, 1200))) {
                    if (!found.isEmpty() && ping(found.get(0).url, 1200)) {
                        setTarget(found.get(0).url, false);
                    }
                }
            } else if (target != null && !ping(target, 1200)) {
                // Retry once before dropping so a brief Wi-Fi roam never wipes a valid Director target.
                if (!ping(target, 1200)) {
                    List<DiscoveredHost> found = discover(500);
                    discovered = found;
                    if (!manualOnly && !found.isEmpty() && ping(found.get(0).url, 1200)) {
                        setTarget(found.get(0).url, false);
                    }
                }
            }
            sendJson(client, "200 OK", statusJson(), "HEAD".equals(method));
            return true;
        }
        if ("/api/director/config".equals(path)) {
            if (!"POST".equals(method)) {
                sendJson(client, "405 Method Not Allowed", "{\"error\":\"Method not allowed\"}", false);
                return false;
            }
            Map<String, String> req = parseFlatJson(new String(body, StandardCharsets.UTF_8));
            String action = req.getOrDefault("action", "");
            if ("disconnect".equals(action)) {
                setTarget(null, true);
                sendJson(client, "200 OK", statusJson(), false);
                return true;
            }
            if ("scan".equals(action)) {
                List<DiscoveredHost> found = discover(600);
                discovered = found;
                if ("true".equals(req.get("autoConnect")) && !found.isEmpty() && ping(found.get(0).url, 1200)) {
                    setTarget(found.get(0).url, false);
                }
                sendJson(client, "200 OK", statusJson(), false);
                return true;
            }
            if ("connect".equals(action)) {
                String candidate = normalizeTarget(req.get("target"));
                if (candidate == null) {
                    sendJson(client, "400 Bad Request",
                            "{\"error\":\"请输入局域网地址，例如 192.168.0.100:8765\"}", false);
                    return false;
                }
                if (!ping(candidate, 1800)) {
                    sendJson(client, "502 Bad Gateway",
                            "{\"error\":\"无法连接导播台，请确认电脑已启动 8765 服务且在同一局域网\"}", false);
                    return false;
                }
                setTarget(candidate, false);
                sendJson(client, "200 OK", statusJson(), false);
                return true;
            }
            sendJson(client, "400 Bad Request", "{\"error\":\"Invalid director config action\"}", false);
            return false;
        }
        if (DEVICE_POST.matcher(path).matches()) {
            if (!"POST".equals(method)) {
                sendJson(client, "405 Method Not Allowed", "{\"error\":\"Method not allowed\"}", false);
                return false;
            }
            return proxyPost(client, path, body);
        }
        if (DEVICE_SSE.matcher(path).matches()) {
            if (!"GET".equals(method)) {
                sendJson(client, "405 Method Not Allowed", "{\"error\":\"Method not allowed\"}", false);
                return false;
            }
            return proxySse(client, path, query, headers.get("last-event-id"), touchActivity);
        }
        sendJson(client, "404 Not Found", "{\"error\":\"Unknown director route\"}", false);
        return false;
    }

    private boolean proxyPost(SocketChannel client, String path, byte[] body) throws IOException {
        String upstream = target;
        if (upstream == null) {
            sendJson(client, "503 Service Unavailable", "{\"error\":\"Director offline\"}", false);
            return false;
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(upstream + path).openConnection(Proxy.NO_PROXY);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(2500);
            conn.setReadTimeout(5000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(body.length);
            conn.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = conn.getOutputStream()) {
                out.write(body);
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] reply = in == null ? new byte[0] : readBounded(in, 65536);
            String status = code + " " + (conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK");
            sendRawJson(client, status, reply, false);
            return code >= 200 && code < 300;
        } catch (IOException e) {
            sendJson(client, "502 Bad Gateway", "{\"error\":\"Director unreachable\"}", false);
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private boolean proxySse(SocketChannel client, String path, String query,
                             String lastEventId, Runnable touchActivity) throws IOException {
        String upstream = target;
        if (upstream == null) {
            sendJson(client, "503 Service Unavailable", "{\"error\":\"Director offline\"}", false);
            return false;
        }
        String suffix = "";
        if (query != null && !query.isEmpty()) {
            if (!query.matches("since=[0-9]{1,12}")) {
                sendJson(client, "400 Bad Request", "{\"error\":\"Invalid cursor\"}", false);
                return false;
            }
            suffix = "?" + query;
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(upstream + path + suffix).openConnection(Proxy.NO_PROXY);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(35000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "text/event-stream");
            if (lastEventId != null && lastEventId.matches("[0-9]{1,12}")) {
                conn.setRequestProperty("Last-Event-ID", lastEventId);
            }
            activeStreams.add(conn);
            int code = conn.getResponseCode();
            if (code != 200) {
                InputStream err = conn.getErrorStream();
                byte[] reply = err == null ? "{}".getBytes(StandardCharsets.UTF_8) : readBounded(err, 8192);
                sendRawJson(client, code + " Error", reply, false);
                return false;
            }
            String header = "HTTP/1.1 200 OK\r\n" + HttpRequest.SECURITY
                    + "Content-Type: text/event-stream\r\nX-Accel-Buffering: no\r\n\r\n";
            writeAll(client, StandardCharsets.US_ASCII.encode(header));
            try (InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[4096];
                while (!closed && target != null) {
                    int read = in.read(buf);
                    if (read < 0) break;
                    if (read > 0) {
                        if (touchActivity != null) touchActivity.run();
                        writeAll(client, ByteBuffer.wrap(buf, 0, read));
                    }
                }
            }
            return true;
        } catch (IOException disconnected) {
            return false;
        } finally {
            if (conn != null) {
                activeStreams.remove(conn);
                conn.disconnect();
            }
        }
    }

    private String statusJson() {
        StringBuilder sb = new StringBuilder(256);
        sb.append("{\"relay\":true,\"available\":").append(target != null)
          .append(",\"manualOnly\":").append(manualOnly)
          .append(",\"target\":").append(target == null ? "null" : quote(target))
          .append(",\"discovered\":[");
        List<DiscoveredHost> list = discovered;
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(',');
            DiscoveredHost host = list.get(i);
            sb.append("{\"url\":").append(quote(host.url)).append(",\"name\":").append(quote(host.name)).append('}');
        }
        sb.append("]}");
        return sb.toString();
    }

    private static void sendJson(SocketChannel client, String status, String json, boolean head) throws IOException {
        sendRawJson(client, status, json.getBytes(StandardCharsets.UTF_8), head);
    }

    private static void sendRawJson(SocketChannel client, String status, byte[] bytes, boolean head) throws IOException {
        HttpRequest.respond(client, status, bytes.length, "Content-Type: application/json\r\n");
        if (!head && bytes.length > 0) writeAll(client, ByteBuffer.wrap(bytes));
    }

    private static void writeAll(SocketChannel client, ByteBuffer buf) throws IOException {
        while (buf.hasRemaining()) {
            if (client.write(buf) <= 0) throw new EOFException();
        }
    }

    private static byte[] readBounded(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int total = 0, read;
        while ((read = in.read(buf)) >= 0) {
            total += read;
            if (total > max) throw new IOException("Upstream response too large");
            out.write(buf, 0, read);
        }
        return out.toByteArray();
    }

    private static Map<String, String> parseFlatJson(String text) {
        Map<String, String> out = new LinkedHashMap<>();
        Matcher m = JSON_STRING.matcher(text);
        while (m.find()) {
            String key = m.group(1);
            String val = m.group(3) != null ? unescape(m.group(3)) : ("null".equals(m.group(2)) ? null : m.group(2));
            if (val != null) out.put(key, val);
        }
        return out;
    }

    private static String unescape(String s) {
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char n = s.charAt(++i);
                sb.append(n == 'n' ? '\n' : n == 'r' ? '\r' : n == 't' ? '\t' : n);
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private static String quote(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') sb.append('\\').append(c);
            else if (c >= 32) sb.append(c);
        }
        return sb.append('"').toString();
    }

    private void closeStreams() {
        for (HttpURLConnection conn : activeStreams) {
            try { conn.disconnect(); } catch (Exception ignored) {}
        }
        activeStreams.clear();
    }

    @Override public void close() {
        closed = true;
        probePool.shutdownNow();
        closeStreams();
    }
}
