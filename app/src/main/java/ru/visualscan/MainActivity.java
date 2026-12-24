package ru.visualscan;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;

public class MainActivity extends Activity {
    WebView web;
    PermissionRequest pendingCamera;
    ValueCallback<Uri[]> chooser;
    byte[] pendingSave;
    NativeCamera nativeCamera;

    @Override
    public void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setJavaScriptEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        nativeCamera = new NativeCamera(this, web);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!"appassets.androidplatform.net".equals(u.getHost())) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
                String path = u.getPath() == null ? "/" : u.getPath();
                if ("/".equals(path)) path = "/index.html";
                String asset = path.startsWith("/") ? path.substring(1) : path;
                if (asset.contains("..")) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
                try {
                    String mime = asset.endsWith(".js") ? "application/javascript" : asset.endsWith(".css") ? "text/css" : "text/html";
                    return new WebResourceResponse(mime, "UTF-8", getAssets().open(asset));
                } catch (IOException e) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest r) {
                runOnUiThread(() -> {
                    if (!"https".equals(r.getOrigin().getScheme()) || !"appassets.androidplatform.net".equals(r.getOrigin().getHost())) {
                        r.deny();
                        return;
                    }
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        r.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        pendingCamera = r;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, 7);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                try {
                    startActivityForResult(p.createIntent(), 1);
                } catch (Exception ex) {
                    chooser.onReceiveValue(null);
                    chooser = null;
                    return false;
                }
                return true;
            }
        });
        web.loadUrl("https://appassets.androidplatform.net/index.html");
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] p, int[] g) {
        super.onRequestPermissionsResult(code, p, g);
        if (code == 7 && pendingCamera != null) {
            if (g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED) {
                pendingCamera.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else {
                pendingCamera.deny();
            }
            pendingCamera = null;
        }
        if (code == 8 && g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED && nativeCamera != null) {
            nativeCamera.start();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (nativeCamera != null) nativeCamera.stop();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 1 && chooser != null) {
            chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            chooser = null;
        }
        if (request == 2) {
            if (result == RESULT_OK && data != null && pendingSave != null) {
                try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
                    o.write(pendingSave);
                    android.widget.Toast.makeText(this, "Файл сохранён", android.widget.Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    android.widget.Toast.makeText(this, "Не удалось сохранить файл", android.widget.Toast.LENGTH_LONG).show();
                }
            }
            pendingSave = null;
        }
    }

    final class Bridge {
        private long logWindow = 0;
        private int logCount = 0;

        @android.webkit.JavascriptInterface
        public synchronized void diagnostic(String event, int a, int b, int c, int d) {
            long now = android.os.SystemClock.elapsedRealtime();
            if (now - logWindow >= 1000) {
                logWindow = now;
                logCount = 0;
            }
            if (++logCount > 10) return;
            if (event == null || !event.matches("[a-z_]{1,32}")) return;
            android.util.Log.i("VisualScanDiag", event + " a=" + a + " b=" + b + " c=" + c + " d=" + d);
        }

        @android.webkit.JavascriptInterface
        public void startNative() {
            runOnUiThread(() -> nativeCamera.start());
        }

        @android.webkit.JavascriptInterface
        public void stopNative() {
            runOnUiThread(() -> nativeCamera.stop());
        }

        @android.webkit.JavascriptInterface
        public void save(String s, String filename) {
            try {
                if (filename == null || filename.isEmpty() || filename.contains("/") || filename.contains("\\")) {
                    throw new IllegalArgumentException("Invalid filename");
                }
                pendingSave = Base64.decode(s, Base64.DEFAULT);
                String mime = java.net.URLConnection.guessContentTypeFromName(filename);
                if (mime == null) mime = "application/octet-stream";
                final String fileType = mime;
                runOnUiThread(() -> {
                    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType(fileType);
                    i.putExtra(Intent.EXTRA_TITLE, filename);
                    startActivityForResult(i, 2);
                });
            } catch (Exception e) {
                android.util.Log.e("VisualScanner", "save failed", e);
            }
        }
    }
}
