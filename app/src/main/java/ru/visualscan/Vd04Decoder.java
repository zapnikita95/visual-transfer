package ru.visualscan;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.zip.CRC32;

final class Vd04Decoder {
    static final int COLS = 320, ROWS = 180, CELL = 4, ORIGIN_X = 160, ORIGIN_Y = 90;
    static final int CANVAS_W = 1600, CANVAS_H = 900, HEADER = 121, CAP = 4679;
    static final int[] PLACES = {3, 5, 6, 7, 9, 10, 11, 12};
    static final int[] HAMMING = new int[4096];

    static {
        for (int word = 0; word < 4096; word++) {
            int[] bits = new int[13];
            for (int j = 0; j < 12; j++) bits[j + 1] = (word >> (11 - j)) & 1;
            int syn = 0;
            for (int p : new int[]{1, 2, 4, 8}) {
                int parity = 0;
                for (int j = 1; j <= 12; j++) if ((j & p) != 0) parity ^= bits[j];
                if (parity != 0) syn |= p;
            }
            int flags = 0;
            if (syn > 12) flags = 2;
            else if (syn != 0) { bits[syn] ^= 1; flags = 1; }
            int value = 0;
            for (int pos : PLACES) value = (value << 1) | bits[pos];
            HAMMING[word] = value | (flags << 8);
        }
    }

    static final class Packet {
        int session, esi, k, symbolSize, fileSize, profile, flags;
        String name, hash;
        byte[] payload;
    }

    static final class Point {
        double x, y;
        int n, bw, bh, minx, maxx, miny, maxy;
        String kind;
    }

    static Packet decodeGray(byte[] gray, int w, int h) {
        List<Point> found = locate(gray, w, h);
        if (found == null) return null;
        double[] H = homography(found);
        if (H == null) return null;
        int[] bits = sample(gray, w, h, H);
        byte[] raw = hamming(bits);
        return parse(raw);
    }

    static List<Point> locate(byte[] gray, int w, int h) {
        boolean[] mask = new boolean[w * h];
        for (int i = 0; i < gray.length; i++) mask[i] = (gray[i] & 255) < 80;
        List<Point> cand = components(mask, w, h);
        int minSide = Math.max(10, Math.round(Math.min(w, h) * 0.018f));
        int maxSide = Math.max(48, Math.round(Math.min(w, h) * 0.12f));
        List<Point> keep = new ArrayList<>();
        for (Point c : cand) {
            if (c.bw < minSide || c.bh < minSide || c.bw > maxSide || c.bh > maxSide) continue;
            double ratio = c.bw / (double) c.bh;
            if (ratio < 0.55 || ratio > 1.8) continue;
            if (quiet(gray, w, h, c) >= 0.12) continue;
            c.kind = classify(gray, w, h, c);
            keep.add(c);
        }
        if (keep.size() < 3) return null;
        Point tl = null, br = null;
        for (Point c : keep) {
            if ("tl".equals(c.kind) && (tl == null || c.n > tl.n)) tl = c;
            if ("br".equals(c.kind) && (br == null || c.n > br.n)) br = c;
        }
        if (tl == null) return null;
        List<Point> rest = new ArrayList<>();
        for (Point c : keep) if (c != tl) rest.add(c);
        if (rest.size() < 2) return null;
        Point guessedBr = br;
        if (guessedBr == null || guessedBr == tl) {
            guessedBr = rest.get(0);
            for (Point c : rest) {
                if (Math.hypot(c.x - tl.x, c.y - tl.y) > Math.hypot(guessedBr.x - tl.x, guessedBr.y - tl.y)) guessedBr = c;
            }
        }
        List<Point> others = new ArrayList<>();
        for (Point c : rest) if (c != guessedBr) others.add(c);
        if (others.size() < 2) return null;
        List<Point> best = null;
        double bestScore = 1e18;
        for (int i = 0; i < others.size(); i++) {
            for (int j = 0; j < others.size(); j++) {
                if (i == j) continue;
                Point tr = others.get(i), bl = others.get(j);
                double width = Math.hypot(tr.x - tl.x, tr.y - tl.y);
                double height = Math.hypot(bl.x - tl.x, bl.y - tl.y);
                if (width < 40 || height < 24) continue;
                double aspect = width / height;
                if (aspect < 1.15 || aspect > 2.6) continue;
                double score = Math.abs(aspect - 1.78) + Math.hypot(tr.x - guessedBr.x, tr.y - tl.y) / Math.max(width, 1);
                if (score < bestScore) {
                    bestScore = score;
                    best = Arrays.asList(tl, tr, guessedBr, bl);
                }
            }
        }
        return best;
    }

    static List<Point> components(boolean[] mask, int w, int h) {
        boolean[] seen = new boolean[w * h];
        int[] q = new int[w * h];
        List<Point> found = new ArrayList<>();
        for (int y = 1; y < h - 1; y++) {
            for (int x = 1; x < w - 1; x++) {
                int start = y * w + x;
                if (!mask[start] || seen[start]) continue;
                int head = 0, tail = 0;
                q[tail++] = start; seen[start] = true;
                int minx = x, maxx = x, miny = y, maxy = y, n = 0;
                while (head < tail) {
                    int a = q[head++], xx = a % w, yy = a / w;
                    n++;
                    if (xx < minx) minx = xx; if (xx > maxx) maxx = xx;
                    if (yy < miny) miny = yy; if (yy > maxy) maxy = yy;
                    int[] ns = {a - 1, a + 1, a - w, a + w};
                    for (int z : ns) {
                        if (z < 0 || z >= w * h || seen[z] || !mask[z]) continue;
                        if (Math.abs((z % w) - xx) + Math.abs(z / w - yy) != 1) continue;
                        seen[z] = true; q[tail++] = z;
                    }
                }
                int bw = maxx - minx + 1, bh = maxy - miny + 1;
                if (bw < 5 || bh < 5 || n < 12) continue;
                Point p = new Point();
                p.x = (minx + maxx + 1) / 2.0; p.y = (miny + maxy + 1) / 2.0;
                p.n = n; p.bw = bw; p.bh = bh; p.minx = minx; p.maxx = maxx; p.miny = miny; p.maxy = maxy;
                found.add(p);
            }
        }
        return found;
    }

    static int pix(byte[] gray, int w, int h, double x, double y) {
        int ix = Math.max(0, Math.min(w - 1, (int) Math.round(x)));
        int iy = Math.max(0, Math.min(h - 1, (int) Math.round(y)));
        return gray[iy * w + ix] & 255;
    }

    static String classify(byte[] gray, int w, int h, Point c) {
        double span = Math.min(c.bw, c.bh);
        double mid = Math.max(3, span * 0.24), rim = Math.max(4, span * 0.42);
        int center = pix(gray, w, h, c.x, c.y);
        int ring = (pix(gray, w, h, c.x + mid, c.y) + pix(gray, w, h, c.x - mid, c.y) + pix(gray, w, h, c.x, c.y + mid) + pix(gray, w, h, c.x, c.y - mid)) / 4;
        int outer = (pix(gray, w, h, c.x + rim, c.y) + pix(gray, w, h, c.x - rim, c.y) + pix(gray, w, h, c.x, c.y + rim) + pix(gray, w, h, c.x, c.y - rim)) / 4;
        if (center < 90 && ring > 140 && outer < 120) return "tl";
        if (center > 140 && ring < 110) return "br";
        return "solid";
    }

    static double quiet(byte[] gray, int w, int h, Point c) {
        int pad = Math.max(4, Math.round(Math.min(c.bw, c.bh) * 0.35f));
        int dark = 0, count = 0;
        for (int y = Math.max(0, c.miny - pad); y <= Math.min(h - 1, c.maxy + pad); y++) {
            for (int x = Math.max(0, c.minx - pad); x <= Math.min(w - 1, c.maxx + pad); x++) {
                if (x >= c.minx && x <= c.maxx && y >= c.miny && y <= c.maxy) continue;
                count++;
                if (pix(gray, w, h, x, y) < 90) dark++;
            }
        }
        return count == 0 ? 1 : dark / (double) count;
    }

    static double[] homography(List<Point> image) {
        double[][] src = {
            {ORIGIN_X - 28, ORIGIN_Y - 28},
            {ORIGIN_X + COLS * CELL + 28, ORIGIN_Y - 28},
            {ORIGIN_X + COLS * CELL + 28, ORIGIN_Y + ROWS * CELL + 28},
            {ORIGIN_X - 28, ORIGIN_Y + ROWS * CELL + 28}
        };
        double[][] A = new double[8][9];
        for (int i = 0; i < 4; i++) {
            double x = src[i][0], y = src[i][1], u = image.get(i).x, v = image.get(i).y;
            A[i * 2] = new double[]{x, y, 1, 0, 0, 0, -u * x, -u * y, u};
            A[i * 2 + 1] = new double[]{0, 0, 0, x, y, 1, -v * x, -v * y, v};
        }
        for (int col = 0; col < 8; col++) {
            int pivot = col;
            for (int row = col + 1; row < 8; row++) if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
            if (Math.abs(A[pivot][col]) < 1e-10) return null;
            double[] tmp = A[col]; A[col] = A[pivot]; A[pivot] = tmp;
            double div = A[col][col];
            for (int j = col; j < 9; j++) A[col][j] /= div;
            for (int row = 0; row < 8; row++) if (row != col) {
                double f = A[row][col];
                for (int j = col; j < 9; j++) A[row][j] -= f * A[col][j];
            }
        }
        return new double[]{A[0][8], A[1][8], A[2][8], A[3][8], A[4][8], A[5][8], A[6][8], A[7][8], 1};
    }

    static double[] apply(double[] H, double x, double y) {
        double z = H[6] * x + H[7] * y + H[8];
        return new double[]{(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z};
    }

    static int[] sample(byte[] gray, int w, int h, double[] H) {
        int[] lum = new int[COLS * ROWS];
        int sum = 0;
        double canvasSpan = Math.hypot((ORIGIN_X + COLS * CELL + 28) - (ORIGIN_X - 28), 0);
        double imageSpan = Math.hypot(apply(H, ORIGIN_X + COLS * CELL + 28, ORIGIN_Y - 28)[0] - apply(H, ORIGIN_X - 28, ORIGIN_Y - 28)[0], apply(H, ORIGIN_X + COLS * CELL + 28, ORIGIN_Y - 28)[1] - apply(H, ORIGIN_X - 28, ORIGIN_Y - 28)[1]);
        int radius = (canvasSpan > 0 && imageSpan / canvasSpan * CELL >= 6) ? 1 : 0;
        for (int y = 0; y < ROWS; y++) {
            for (int x = 0; x < COLS; x++) {
                double[] p = apply(H, ORIGIN_X + (x + 0.5) * CELL, ORIGIN_Y + (y + 0.5) * CELL);
                int ix = Math.max(0, Math.min(w - 1, (int) Math.round(p[0])));
                int iy = Math.max(0, Math.min(h - 1, (int) Math.round(p[1])));
                int acc = 0, n = 0;
                for (int dy = -radius; dy <= radius; dy++) for (int dx = -radius; dx <= radius; dx++) {
                    int xx = ix + dx, yy = iy + dy;
                    if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
                    acc += gray[yy * w + xx] & 255; n++;
                }
                lum[y * COLS + x] = acc / Math.max(1, n);
                sum += lum[y * COLS + x];
            }
        }
        int threshold = sum / lum.length;
        int[] bits = new int[lum.length];
        for (int i = 0; i < lum.length; i++) bits[i] = lum[i] < threshold ? 1 : 0;
        return bits;
    }

    static byte[] hamming(int[] bits) {
        byte[] out = new byte[bits.length / 12];
        for (int i = 0; i < out.length; i++) {
            int word = 0;
            for (int j = 0; j < 12; j++) word = (word << 1) | bits[i * 12 + j];
            out[i] = (byte) (HAMMING[word] & 255);
        }
        return out;
    }

    static Packet parse(byte[] bytes) {
        if (bytes.length < HEADER) return null;
        if (bytes[0] != 'V' || bytes[1] != 'D' || bytes[2] != '0' || bytes[3] != '4' || bytes[4] != 1) return null;
        CRC32 crc = new CRC32();
        crc.update(bytes, 0, 117);
        long got = ((bytes[117] & 255L) << 24) | ((bytes[118] & 255L) << 16) | ((bytes[119] & 255L) << 8) | (bytes[120] & 255L);
        int nameLen = bytes[17] & 255;
        if (nameLen < 1 || nameLen > 63) return null;
        Packet p = new Packet();
        p.profile = bytes[5] & 255;
        p.session = u32(bytes, 6);
        p.esi = u16(bytes, 10);
        p.k = u16(bytes, 12);
        p.symbolSize = u16(bytes, 14);
        p.flags = bytes[16] & 255;
        p.fileSize = u32(bytes, 18);
        if (p.fileSize < 1 || p.fileSize > 16777216 || p.symbolSize != CAP || p.k != (p.fileSize + CAP - 1) / CAP) return null;
        if (bytes.length < HEADER + p.symbolSize) return null;
        if ((p.flags & 8) != 0) crc.update(bytes, HEADER, p.symbolSize);
        if (crc.getValue() != got) return null;
        StringBuilder hash = new StringBuilder();
        for (int i = 22; i < 54; i++) hash.append(String.format("%02x", bytes[i] & 255));
        p.hash = hash.toString();
        p.name = new String(bytes, 54, nameLen, StandardCharsets.UTF_8);
        if (p.name.indexOf('/') >= 0 || p.name.indexOf('\\') >= 0) return null;
        p.payload = Arrays.copyOfRange(bytes, HEADER, HEADER + CAP);
        return p;
    }

    static int u16(byte[] b, int i) { return ((b[i] & 255) << 8) | (b[i + 1] & 255); }
    static int u32(byte[] b, int i) { return (u16(b, i) << 16) | u16(b, i + 2); }
}
