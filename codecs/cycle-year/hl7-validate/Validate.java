import org.hl7.fhir.validation.ValidationEngine;
import org.hl7.fhir.utilities.FhirPublication;
import org.hl7.fhir.model.utilities.formats.FhirFormat;
import org.hl7.fhir.model.core.OperationOutcome;
import java.nio.file.*;
import java.util.*;

public class Validate {
  // args: txServer|n/a  igDir(or -)  profileUrl(or -)  file...
  public static void main(String[] a) throws Exception {
    ValidationEngine.ValidationEngineBuilder b = new ValidationEngine.ValidationEngineBuilder().withVersion("4.0.1").withUserAgent("cycle-year-check");
    if (a[0].equals("n/a")) b = b.withNoTerminologyServer().withCanRunWithoutTerminologyServer(true);
    else b = b.withTxServer(a[0], null, FhirPublication.R4, false);
    ValidationEngine ve = b.fromSource("hl7.fhir.r4.core#4.0.1");
    if (!a[1].equals("-")) for (String dir : a[1].split(",")) ve.getIgLoader().loadIg(ve.getIgs(), ve.getBinaries(), dir, false);
    List<String> profiles = new ArrayList<>();
    if (!a[2].equals("-")) profiles.addAll(Arrays.asList(a[2].split(",")));
    for (int i = 3; i < a.length; i++) {
      byte[] src = Files.readAllBytes(Paths.get(a[i]));
      OperationOutcome oo = ve.validate(src, FhirFormat.JSON, profiles, new ArrayList<>());
      int e = 0, w = 0, inf = 0;
      for (OperationOutcome.OperationOutcomeIssueComponent iss : oo.getIssueList()) {
        String sev = iss.getSeverity().toCode();
        if (sev.equals("error") || sev.equals("fatal")) e++; else if (sev.equals("warning")) w++; else inf++;
        String loc = iss.getExpressionList().isEmpty() ? "" : iss.getExpressionList().get(0).getValue();
        System.out.println("ISSUE\t" + a[i] + "\t" + sev + "\t" + loc + "\t" + iss.getDetails().getText());
      }
      System.out.println("SUMMARY\t" + a[i] + "\terrors=" + e + "\twarnings=" + w + "\tinfo=" + inf);
    }
  }
}
