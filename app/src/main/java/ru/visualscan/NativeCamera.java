package ru.visualscan;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.Range;
import android.util.Size;
import android.webkit.WebView;
import java.nio.ByteBuffer;
import java.util.Collections;
import org.json.JSONObject;

final class NativeCamera {
    private final Activity activity;
    private final WebView web;
    private HandlerThread thread;
    private Handler handler;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader reader;
    private volatile boolean running;
    private int frames, located, accepted;
    private long lastReport;

    NativeCamera(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    @SuppressLint("MissingPermission")
    synchronized void start() {
        if (running) return;
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[]{Manifest.permission.CAMERA}, 8);
            return;
        }
        running = true;
        thread = new HandlerThread("vd04-native");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(this::open);
    }

    synchronized void stop() {
        running = false;
        try { if (session != null) session.close(); } catch (Exception ignored) {}
        try { if (camera != null) camera.close(); } catch (Exception ignored) {}
        try { if (reader != null) reader.close(); } catch (Exception ignored) {}
        session = null; camera = null; reader = null;
        if (thread != null) { thread.quitSafely(); thread = null; }
    }

    @SuppressLint("MissingPermission")
    private void open() {
        try {
            CameraManager manager = (CameraManager) activity.getSystemService(Context.CAMERA_SERVICE);
            String chosen = null;
            Size size = new Size(1280, 720);
            Range<Integer> fps = null;
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics ch = manager.getCameraCharacteristics(id);
                Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    chosen = id;
                    Size[] sizes = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888);
                    size = pick(sizes);
                    Range<Integer>[] ranges = ch.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
                    if (ranges != null && ranges.length > 0) fps = ranges[ranges.length - 1];
                    break;
                }
            }
            if (chosen == null) {
                reportStatus("Нативная камера не нашла заднюю камеру.");
                stop();
                return;
            }
            final Size chosenSize = size;
            final Range<Integer> chosenFps = fps;
            reader = ImageReader.newInstance(chosenSize.getWidth(), chosenSize.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::onImage, handler);
            reportCamera("Нативная камера: " + chosenSize.getWidth() + "×" + chosenSize.getHeight() + (chosenFps != null ? " · AE " + chosenFps : ""));
            manager.openCamera(chosen, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (!running) { device.close(); return; }
                    camera = device;
                    try {
                        device.createCaptureSession(Collections.singletonList(reader.getSurface()), new CameraCaptureSession.StateCallback() {
                            @Override public void onConfigured(CameraCaptureSession s) {
                                if (!running) { s.close(); return; }
                                session = s;
                                try {
                                    CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                                    b.addTarget(reader.getSurface());
                                    b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                                    b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
                                    b.set(CaptureRequest.CONTROL_AWB_MODE, CaptureRequest.CONTROL_AWB_MODE_AUTO);
                                    if (chosenFps != null) b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, chosenFps);
                                    s.setRepeatingRequest(b.build(), null, handler);
                                } catch (CameraAccessException e) {
                                    reportStatus("Не удалось запустить нативный захват.");
                                }
                            }
                            @Override public void onConfigureFailed(CameraCaptureSession s) {
                                reportStatus("Нативная сессия камеры не собралась.");
                                s.close();
                                stop();
                            }
                        }, handler);
                    } catch (CameraAccessException e) {
                        reportStatus("Нативная камера недоступна.");
                    }
                }
                @Override public void onDisconnected(CameraDevice device) { device.close(); stop(); }
                @Override public void onError(CameraDevice device, int error) { device.close(); reportStatus("Ошибка нативной камеры: " + error); stop(); }
            }, handler);
        } catch (Exception e) {
            reportStatus("Нативный тракт не запустился: " + e.getMessage());
            stop();
        }
    }

    private Size pick(Size[] sizes) {
        Size best = sizes[0];
        int bestScore = Integer.MAX_VALUE;
        for (Size s : sizes) {
            int score = Math.abs(s.getWidth() - 1280) + Math.abs(s.getHeight() - 720);
            if (s.getWidth() >= 1280 && score < bestScore) { best = s; bestScore = score; }
        }
        return best;
    }

    private void onImage(ImageReader r) {
        Image image = null;
        try {
            image = r.acquireLatestImage();
            if (image == null || !running) return;
            frames++;
            byte[] gray = yPlane(image);
            Vd04Decoder.Packet packet = Vd04Decoder.decodeGray(gray, image.getWidth(), image.getHeight());
            if (packet != null) {
                located++;
                accepted++;
                JSONObject json = new JSONObject();
                json.put("session", packet.session);
                json.put("esi", packet.esi);
                json.put("k", packet.k);
                json.put("flags", packet.flags);
                json.put("symbolSize", packet.symbolSize);
                json.put("fileSize", packet.fileSize);
                json.put("name", packet.name);
                json.put("hash", packet.hash);
                json.put("payload", Base64.encodeToString(packet.payload, Base64.NO_WRAP));
                final String payload = json.toString();
                activity.runOnUiThread(() -> web.evaluateJavascript("window.VTNative && VTNative.onPacket(" + payload + ")", null));
            }
            long now = android.os.SystemClock.elapsedRealtime();
            if (now - lastReport > 400) {
                lastReport = now;
                reportCamera("Нативный YUV: кадры " + frames + ", пакеты " + accepted);
            }
        } catch (Exception ignored) {
        } finally {
            if (image != null) image.close();
        }
    }

    private byte[] yPlane(Image image) {
        Image.Plane y = image.getPlanes()[0];
        ByteBuffer buf = y.getBuffer();
        int w = image.getWidth(), h = image.getHeight();
        int rowStride = y.getRowStride();
        int pixelStride = y.getPixelStride();
        byte[] gray = new byte[w * h];
        byte[] row = new byte[rowStride];
        for (int i = 0; i < h; i++) {
            int remaining = Math.min(rowStride, buf.remaining());
            buf.get(row, 0, remaining);
            for (int x = 0; x < w; x++) gray[i * w + x] = row[x * pixelStride];
        }
        return gray;
    }

    private void reportStatus(String text) {
        activity.runOnUiThread(() -> web.evaluateJavascript("window.VTNative && VTNative.onStatus(" + JSONObject.quote(text) + ")", null));
    }

    private void reportCamera(String text) {
        activity.runOnUiThread(() -> web.evaluateJavascript("window.VTNative && VTNative.onCamera(" + JSONObject.quote(text) + ")", null));
    }
}
