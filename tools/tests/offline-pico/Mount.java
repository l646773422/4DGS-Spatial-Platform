package org.lumina.offline;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.channels.FileChannel;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;

public final class Mount {
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        Map<String, FileChannel> channels = new HashMap<>();
        Map<String, LogicalFile.Blob> blobs = new HashMap<>();
        Map<String, LogicalFile> files = new HashMap<>();
        for (String line : Files.readAllLines(root.resolve("routes.tsv"))) {
            String[] row = line.split("\t");
            if (row[0].equals("blob")) {
                if (!channels.containsKey(row[2])) channels.put(row[2], FileChannel.open(root.resolve(row[2])));
                blobs.put(row[1], new LogicalFile.Blob(channels.get(row[2]),
                        Long.parseLong(row[3]), Long.parseLong(row[4])));
            } else {
                ArrayList<LogicalFile.Span> spans = new ArrayList<>();
                for (int i = 5; i < row.length; i += 4) {
                    spans.add(new LogicalFile.Span(blobs.get(row[i]), Long.parseLong(row[i+1]),
                            Long.parseLong(row[i+2]), Long.parseLong(row[i+3])));
                }
                files.put(row[1], new LogicalFile(Long.parseLong(row[2]), row[3], row[4], spans));
            }
        }
        boolean enableRelay = false;
        String directorUrl = null;
        int discoveryPort = DirectorRelay.DEFAULT_DISCOVERY_PORT;
        for (int i = 1; i < args.length; i++) {
            if ("--relay".equals(args[i])) {
                enableRelay = true;
            } else if ("--director".equals(args[i]) && i + 1 < args.length) {
                enableRelay = true;
                directorUrl = args[++i];
            } else if ("--discovery-port".equals(args[i]) && i + 1 < args.length) {
                enableRelay = true;
                discoveryPort = Integer.parseInt(args[++i]);
            }
        }
        DirectorRelay relay = enableRelay ? new DirectorRelay(directorUrl, false, discoveryPort, null) : null;
        try (LoopbackServer server = new LoopbackServer(files, 0, relay)) {
            server.start();
            if (relay != null) relay.probeAsync();
            System.out.println(server.baseUrl());
            System.out.flush();
            System.in.read();
        } finally {
            if (relay != null) relay.close();
            for (FileChannel file : channels.values()) file.close();
        }
    }
}
