package org.lumina.offline;

import java.io.Closeable;
import java.io.IOException;
import java.net.BindException;
import java.net.InetSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

final class LoopbackServer implements Closeable {
    private final ServerSocketChannel socket;
    private final String host, prefix;
    private final Map<String, LogicalFile> files;
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(8, 8, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(16));
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
    private final Map<SocketChannel, Long> connections = new ConcurrentHashMap<>();
    private volatile long activity = System.nanoTime();
    final AtomicLong fastBytes = new AtomicLong(), bufferedBytes = new AtomicLong(), requests = new AtomicLong();
    final AtomicLong fallbackCount = new AtomicLong(), rangeCount = new AtomicLong(), maxRequestMs = new AtomicLong();

    LoopbackServer(Map<String, LogicalFile> files, int preferredPort) throws IOException {
        this.files = new HashMap<>(files);
        byte[] random = new byte[24];
        new SecureRandom().nextBytes(random);
        prefix = "/s/" + Base64.getUrlEncoder().withoutPadding().encodeToString(random);
        ServerSocketChannel bound;
        try {
            bound = bind(preferredPort);
        } catch (BindException taken) {
            bound = bind(0);
        }
        socket = bound;
        host = "127.0.0.1:" + port();
    }

    private static ServerSocketChannel bind(int port) throws IOException {
        ServerSocketChannel listener = ServerSocketChannel.open();
        try {
            listener.bind(new InetSocketAddress("127.0.0.1", port), 24);
            return listener;
        } catch (IOException e) {
            listener.close();
            throw e;
        }
    }

    int port() { return socket.socket().getLocalPort(); }
    String baseUrl() { return "http://" + host + prefix; }
    boolean idle() { return System.nanoTime() - activity > TimeUnit.MINUTES.toNanos(10); }

    void start() {
        timer.scheduleWithFixedDelay(() -> {
            long now = System.nanoTime();
            connections.forEach((client, last) -> {
                if (now - last > TimeUnit.SECONDS.toNanos(20)) discard(client);
            });
        }, 5, 5, TimeUnit.SECONDS);
        new Thread(this::accept, "show-loopback").start();
    }

    private void accept() {
        while (socket.isOpen()) {
            SocketChannel client = null;
            try {
                client = socket.accept();
                client.socket().setSoTimeout(5000);
                client.socket().setTcpNoDelay(true);
                connections.put(client, System.nanoTime());
                SocketChannel accepted = client;
                workers.execute(() -> handle(accepted));
            } catch (IOException | java.util.concurrent.RejectedExecutionException e) {
                if (client != null) discard(client);
                if (!socket.isOpen()) return;
            }
        }
    }

    private void handle(SocketChannel client) {
        long start = System.nanoTime();
        try {
            HttpRequest request;
            try {
                request = new HttpRequest(client.socket().getInputStream());
            } catch (IllegalArgumentException malformed) {
                HttpRequest.respond(client, "400 Bad Request", 0, "");
                return;
            }
            LogicalFile.Progress transfer = new LogicalFile.Progress() {
                private boolean counted;

                @Override public void sent(long count, boolean fallback) {
                    if (fallback && !counted) {
                        fallbackCount.incrementAndGet();
                        counted = true;
                    }
                    (fallback ? bufferedBytes : fastBytes).addAndGet(count);
                    activity = System.nanoTime();
                    connections.replace(client, activity);
                }
            };
            if (request.serve(client, host, prefix, files, transfer)) {
                long end = System.nanoTime();
                activity = end;
                requests.incrementAndGet();
                if (request.partial()) rangeCount.incrementAndGet();
                maxRequestMs.accumulateAndGet(TimeUnit.NANOSECONDS.toMillis(end - start), Math::max);
            }
        } catch (IOException disconnected) {
            // The browser cancels speculative ranges when the selected show changes.
        } finally {
            discard(client);
        }
    }

    private void discard(SocketChannel client) {
        connections.remove(client);
        try { client.close(); } catch (IOException ignored) {}
    }

    @Override public void close() {
        try { socket.close(); } catch (IOException ignored) {}
        timer.shutdownNow();
        workers.shutdown();
        for (SocketChannel client : connections.keySet()) discard(client);
    }
}
