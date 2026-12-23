package org.lumina.offline;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.util.AtomicFile;
import android.util.JsonReader;
import android.util.JsonToken;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class Release {
    static final int LIMIT = 4 * 1024 * 1024;
    static final String MANIFEST = "offline-manifest.json", SIGNATURE = "offline-manifest.sig";
    final String id, title, digest, directorUrl;
    final long version;
    final boolean classic;
    final Map<String, MediaImport.Piece> media = new LinkedHashMap<>();
    private final Context context;
    private final byte[] key;
    private final JSONArray files, blobs;
    private final AtomicFile pointer;

    Release(Context app) throws Exception {
        context = app.getApplicationContext();
        AssetManager assets = context.getAssets();
        key = Integrity.bounded(assets.open("offline/trusted-key.der"), 256);
        byte[] bytes = Integrity.bounded(assets.open("offline/" + MANIFEST), LIMIT);
        Integrity.verify(key, bytes, Integrity.bounded(assets.open("offline/" + SIGNATURE), 128));
        digest = Integrity.hex(Integrity.sha().digest(bytes));
        String text = new String(bytes, StandardCharsets.UTF_8);
        try (JsonReader reader = new JsonReader(new StringReader(text))) {
            uniqueKeys(reader, 0);
            if (reader.peek() != JsonToken.END_DOCUMENT) throw new IOException("Unexpected manifest data");
        }
        JSONObject manifest = new JSONObject(text);
        version = manifest.getLong("release");
        String packageName = context.getPackageName();
        if (manifest.getInt("schemaVersion") != 1 || manifest.getInt("runtimeApi") != 1
                || !manifest.getString("keyId").equals(Integrity.hex(Integrity.sha().digest(key)))
                || !packageName.equals(manifest.getString("packageId"))
                || version != context.getPackageManager().getPackageInfo(packageName, 0).getLongVersionCode())
            throw new IOException("演出版本与应用不匹配");
        id = manifest.getString("defaultShowId");
        JSONObject first = manifest.getJSONArray("shows").getJSONObject(0);
        if (!id.matches("[a-z0-9][a-z0-9-]{0,63}") || !id.equals(first.getString("id")))
            throw new IOException("无效的首映剧目");
        title = first.getString("title");
        classic = manifest.getBoolean("classic");
        directorUrl = DirectorRelay.normalizeTarget(manifest.optString("directorUrl", null));
        files = manifest.getJSONArray("files");
        blobs = manifest.getJSONArray("blobs");
        File directory = context.getDir("media", Context.MODE_PRIVATE);
        pointer = new AtomicFile(new File(context.getFilesDir(), "active.json"));
        Set<String> names = new HashSet<>(), ids = new HashSet<>();
        for (int i = 0; i < blobs.length(); i++) {
            JSONObject row = blobs.getJSONObject(i);
            String sha = row.getString("id"), name = row.getString("name");
            if (!names.add(name) || !ids.add(sha) || !sha.matches("[a-f0-9]{64}")
                    || !sha.equals(row.getString("sha256"))) throw new IOException("Invalid blob");
            if ("media".equals(row.getString("storage"))) {
                media.put(sha, new MediaImport.Piece(directory, name, sha, row.getLong("bytes")));
            } else if (!"apk".equals(row.getString("storage")) || !name.equals("data/" + sha + ".bin")) {
                throw new IOException("Invalid APK asset");
            }
        }
        if (!(media.isEmpty() ? "apk" : "dir").equals(manifest.getString("format")))
            throw new IOException("清单中的分发方式与资源不符");
        JSONObject active = active();
        if (active.optLong("release") > version || (active.optLong("release") == version
                && !digest.equals(active.optString("digest")))) throw new IOException("拒绝覆盖已激活的演出版本");
    }

    private static void uniqueKeys(JsonReader reader, int depth) throws IOException {
        if (depth > 12) throw new IOException("Manifest nesting limit");
        if (reader.peek() == JsonToken.BEGIN_OBJECT) {
            Set<String> seen = new HashSet<>();
            reader.beginObject();
            while (reader.hasNext()) {
                if (!seen.add(reader.nextName())) throw new IOException("Duplicate manifest key");
                uniqueKeys(reader, depth + 1);
            }
            reader.endObject();
        } else if (reader.peek() == JsonToken.BEGIN_ARRAY) {
            reader.beginArray();
            while (reader.hasNext()) uniqueKeys(reader, depth + 1);
            reader.endArray();
        } else reader.skipValue();
    }

    private JSONObject active() throws Exception {
        if (!pointer.getBaseFile().exists()) return new JSONObject();
        return new JSONObject(new String(pointer.readFully(), StandardCharsets.UTF_8));
    }

    private String identity() {
        StringBuilder stamp = new StringBuilder(digest);
        for (MediaImport.Piece piece : media.values()) {
            stamp.append(':').append(piece.file.length()).append(':').append(piece.file.lastModified());
        }
        return Integrity.hex(Integrity.sha().digest(stamp.toString().getBytes(StandardCharsets.UTF_8)));
    }

    boolean ready() throws Exception {
        JSONObject state = active();
        return digest.equals(state.optString("digest")) && identity().equals(state.optString("identity"));
    }

    File importFolder() {
        File root = context.getExternalFilesDir("import");
        if (root == null) return null;
        File folder = new File(root, Long.toString(version));
        if (!folder.isDirectory() && !folder.mkdir()) return null;
        return folder.canRead() && folder.canExecute() ? folder : null;
    }

    MediaImport.Source staged() throws IOException {
        File folder = importFolder();
        if (folder == null || !folder.isDirectory()) throw new IOException("请先从电脑传送本版本的演出");
        File base = folder.getCanonicalFile();
        return name -> {
            File file = new File(base, name);
            if (!file.equals(file.getCanonicalFile()) || !file.isFile()) throw new IOException("缺少 " + name);
            return new FileInputStream(file);
        };
    }

    void install(MediaImport.Source source, MediaImport.Progress progress) throws Exception {
        byte[] bytes = Integrity.bounded(source.open(MANIFEST), LIMIT);
        Integrity.verify(key, bytes, Integrity.bounded(source.open(SIGNATURE), 128));
        if (!digest.equals(Integrity.hex(Integrity.sha().digest(bytes)))) throw new IOException("请选择本安装包配套的目录");
        MediaImport.copy(media.values(), source, progress);
        verifyAndActivate();
    }

    void verifyAndActivate() throws Exception {
        try (Snapshot snapshot = mount()) {
            ByteBuffer buffer = ByteBuffer.allocate(LogicalFile.BUFFER);
            for (LogicalFile file : snapshot.files.values()) {
                MessageDigest hash = Integrity.sha();
                file.digest(hash, buffer);
                if (!file.etag.equals("\"" + Integrity.hex(hash.digest()) + "\""))
                    throw new IOException("演出内容校验失败，请重新导入对应分片或重新安装");
            }
        }
        JSONObject state = active();
        String previous = digest.equals(state.optString("digest"))
                ? state.optString("previous") : state.optString("digest");
        JSONObject next = new JSONObject().put("digest", digest).put("release", version)
                .put("identity", identity()).put("previous", previous);
        FileOutputStream output = pointer.startWrite();
        try {
            output.write(next.toString().getBytes(StandardCharsets.UTF_8));
            pointer.finishWrite(output);
        } catch (IOException e) {
            pointer.failWrite(output);
            throw e;
        }
        if (!ready()) throw new IOException("无法激活已校验的演出");
    }

    static final class Snapshot implements Closeable {
        final Map<String, LogicalFile> files = new HashMap<>();
        private final ArrayList<FileInputStream> open = new ArrayList<>();

        FileChannel channel(File file) throws IOException {
            FileInputStream input = new FileInputStream(file);
            open.add(input);
            return input.getChannel();
        }

        @Override public void close() {
            for (FileInputStream file : open) {
                try { file.close(); } catch (IOException ignored) {}
            }
        }
    }

    Snapshot mount() throws Exception {
        Snapshot result = new Snapshot();
        try {
            Map<String, LogicalFile.Blob> data = new HashMap<>();
            FileChannel apk = result.channel(new File(context.getApplicationInfo().sourceDir));
            for (int i = 0; i < blobs.length(); i++) {
                JSONObject row = blobs.getJSONObject(i);
                String sha = row.getString("id");
                long size = row.getLong("bytes");
                MediaImport.Piece piece = media.get(sha);
                if (piece != null) {
                    if (!piece.file.isFile() || piece.file.length() != size)
                        throw new IOException("请重新导入 " + piece.name);
                    data.put(sha, new LogicalFile.Blob(result.channel(piece.file), 0, size));
                } else {
                    try (AssetFileDescriptor fd = context.getAssets().openFd("offline/" + row.getString("name"))) {
                        long offset = fd.getStartOffset();
                        if (fd.getLength() != size || offset % 4096 != 0) throw new IOException("APK 资源未对齐");
                        data.put(sha, new LogicalFile.Blob(apk, offset, size));
                    }
                }
            }
            for (int i = 0; i < files.length(); i++) {
                JSONObject row = files.getJSONObject(i);
                String path = row.getString("path");
                if (!HttpRequest.safePath(path) || !(path.startsWith("/ar/") || path.startsWith("/api/"))
                        || result.files.containsKey(path)) throw new IOException("Invalid route");
                JSONArray spans = row.getJSONArray("spans");
                ArrayList<LogicalFile.Span> parts = new ArrayList<>();
                for (int j = 0; j < spans.length(); j++) {
                    JSONObject span = spans.getJSONObject(j);
                    String sha = span.getString("blobId");
                    if (media.containsKey(sha) && !path.matches("/ar/content/.*\\.(gsseq|pcm|ftc|ply|glb|hdr|ogg|m4a|wav|png|jpg|webp|ktx2)"))
                        throw new IOException("Executable companion data refused");
                    parts.add(new LogicalFile.Span(data.get(sha), span.getLong("logicalStart"),
                            span.getLong("length"), span.getLong("blobOffset")));
                }
                result.files.put(path, new LogicalFile(row.getLong("bytes"), row.getString("mime"),
                        row.getString("sha256"), parts));
            }
            return result;
        } catch (Exception e) {
            result.close();
            throw e;
        }
    }
}
