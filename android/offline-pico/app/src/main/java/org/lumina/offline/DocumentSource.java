package org.lumina.offline;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

final class DocumentSource implements MediaImport.Source {
    private final ContentResolver resolver;
    private final Map<String, Uri> entries = new HashMap<>();

    DocumentSource(ContentResolver resolver, Intent selection, boolean tree) throws IOException {
        this.resolver = resolver;
        Uri uri = selection.getData();
        if (tree) {
            if (uri == null || !DocumentsContract.isTreeUri(uri)) throw new IOException("请选择演出子目录");
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri));
            String[] projection = {DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_DOCUMENT_ID};
            try (Cursor cursor = resolver.query(children, projection, null, null, null)) {
                if (cursor == null) throw new IOException("无法读取目录");
                while (cursor.moveToNext()) add(cursor.getString(0),
                        DocumentsContract.buildDocumentUriUsingTree(uri, cursor.getString(1)));
            }
        } else {
            ClipData data = selection.getClipData();
            if (data == null) addFile(uri);
            else for (int i = 0; i < data.getItemCount(); i++) addFile(data.getItemAt(i).getUri());
        }
    }

    private void addFile(Uri uri) throws IOException {
        if (uri == null || !"content".equals(uri.getScheme())) throw new IOException("文件选择无效");
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) throw new IOException("无法读取文件名");
            add(cursor.getString(0), uri);
        }
    }

    private void add(String name, Uri uri) throws IOException {
        if (name == null || !(name.equals(Release.MANIFEST) || name.equals(Release.SIGNATURE)
                || name.matches("media-[0-9]{5}\\.bin"))) return;
        if (entries.put(name, uri) != null) throw new IOException("同名文件 " + name);
    }

    @Override public InputStream open(String name) throws IOException {
        Uri uri = entries.get(name);
        if (uri == null) throw new IOException("缺少 " + name);
        InputStream input = resolver.openInputStream(uri);
        if (input == null) throw new IOException("无法读取 " + name);
        return input;
    }
}
