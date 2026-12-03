import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;

// usage: java -cp core.jar Zx.java listfile out.tsv  -> file \t default_sha \t tryharder_sha
public class Zx {
  static String sha(String s) throws Exception {
    byte[] d = MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
    StringBuilder sb = new StringBuilder(); for (byte x : d) sb.append(String.format("%02x", x)); return sb.toString();
  }
  static String dec(LuminanceSource src, boolean th) {
    Map<DecodeHintType, Object> h = new EnumMap<>(DecodeHintType.class);
    if (th) h.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
    try { return sha(new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(src)), h).getText()); }
    catch (Exception e) { return "-"; }
  }
  public static void main(String[] a) throws Exception {
    List<String> files = Files.readAllLines(Path.of(a[0]));
    ExecutorService ex = Executors.newFixedThreadPool(Integer.parseInt(System.getenv().getOrDefault("THREADS", "6")));
    List<Future<String>> fu = new ArrayList<>();
    for (String f : files) fu.add(ex.submit(() -> {
      BufferedImage im = ImageIO.read(new File(f));
      int w = im.getWidth(), hh = im.getHeight();
      byte[] lum = new byte[w * hh];
      int[] px = im.getRaster().getPixels(0, 0, w, hh, (int[]) null);
      int bands = im.getRaster().getNumBands();
      for (int i = 0; i < w * hh; i++) lum[i] = (byte) px[i * bands];
      LuminanceSource src = new PlanarYUVLuminanceSource(lum, w, hh, 0, 0, w, hh, false);
      return f + "\t" + dec(src, false) + "\t" + dec(src, true);
    }));
    try (PrintWriter pw = new PrintWriter(a[1])) { for (Future<String> x : fu) pw.println(x.get()); }
    ex.shutdown();
  }
}
