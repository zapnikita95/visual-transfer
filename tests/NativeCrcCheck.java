package ru.visualscan;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

/** JVM cross-check of the same native parser used by Camera2. */
public final class NativeCrcCheck {
    public static void main(String[] args) throws Exception {
        byte[] clean = Files.readAllBytes(Path.of(args[0]));
        byte[] corrupt = Files.readAllBytes(Path.of(args[1]));
        byte[] truncated = Files.readAllBytes(Path.of(args[2]));
        byte[] legacy = Files.readAllBytes(Path.of(args[3]));
        Vd04Decoder.Packet packet = Vd04Decoder.parse(clean);
        if (packet == null || (packet.flags & 8) == 0) throw new AssertionError("new packet rejected");
        if (!Arrays.equals(packet.payload, Arrays.copyOfRange(clean, 121, clean.length))) throw new AssertionError("payload mismatch");
        if (Vd04Decoder.parse(corrupt) != null) throw new AssertionError("corrupt payload accepted");
        if (Vd04Decoder.parse(truncated) != null) throw new AssertionError("truncated packet accepted");
        if (Vd04Decoder.parse(legacy) == null) throw new AssertionError("legacy packet rejected");
        if (Vd04Decoder.parse(clean) == null) throw new AssertionError("clean retransmission rejected");
        System.out.println("native profile 1 CRC, legacy and retry: PASS");
    }
}
