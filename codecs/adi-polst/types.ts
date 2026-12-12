/**
 * Internal TypeScript types for the adi-polst Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2AdiPolstCardContents {
  bundle: Shc2AdiPolstBundle;
  shlink?: ShlInput;
}

export interface Shc2AdiPolstBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  identifier?: Shc2AdiPolstIdentifier;
  type: "document";
  timestamp?: FhirInstant;
  entry: Shc2AdiPolstBundleEntry[];
}

export interface Shc2AdiPolstBundleEntry {
  fullUrl: string;
  resource: Shc2AdiPolstBundleResource;
}

export type Shc2AdiPolstBundleResource =
  | Shc2AdiPolstComposition
  | Shc2AdiPolstPatient
  | Shc2AdiPolstProxy
  | Shc2AdiPolstConsent
  | Shc2AdiPolstOrder
  | Shc2AdiPolstPreferenceObservation
  | Shc2AdiPolstGoal
  | Shc2AdiPolstPractitioner
  | Shc2AdiPolstProvenance;

export interface Shc2AdiPolstComposition {
  resourceType: "Composition";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  extension?: [Shc2AdiPolstDocumentRevokeStatusExtension];
  status: "final";
  type: Shc2AdiPolstCodeableConcept;
  category: [Shc2AdiPolstCodeableConcept];
  subject: Shc2AdiPolstReference;
  date: FhirInstant | IsoDate;
  author: [Shc2AdiPolstReference];
  title: string;
  attester?: Shc2AdiPolstAttester[];
  section: Shc2AdiPolstCompositionSection[];
}

export interface Shc2AdiPolstAttester {
  mode: AttesterMode;
  time: FhirInstant | IsoDate;
  party: Shc2AdiPolstReference;
}

export interface Shc2AdiPolstCompositionSection {
  title: string;
  code: Shc2AdiPolstCodeableConcept;
  text: Shc2AdiPolstNarrative;
  entry: Shc2AdiPolstReference[];
}

export interface Shc2AdiPolstNarrative {
  status: "generated";
  div: string;
}

export interface Shc2AdiPolstPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  identifier?: [Shc2AdiPolstIdentifier];
  name: [Shc2AdiPolstPatientName];
  gender?: AdministrativeGender;
  birthDate: IsoDate;
  address?: [Shc2AdiPolstTextAddress];
}

export interface Shc2AdiPolstPatientName {
  family: string;
  given: string[];
}

export interface Shc2AdiPolstTextAddress {
  text: string;
}

export interface Shc2AdiPolstProxy {
  resourceType: "RelatedPerson";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  text?: Shc2AdiPolstNarrative;
  active: true;
  patient: Shc2AdiPolstReference;
  relationship: [Shc2AdiPolstCodeableConcept, Shc2AdiPolstCodeableConcept];
  name: [Shc2AdiPolstTextHumanName];
  telecom: Shc2AdiPolstProxyTelecom[];
}

export interface Shc2AdiPolstTextHumanName {
  text: string;
}

export interface Shc2AdiPolstProxyTelecom {
  system: ProxyTelecomSystem;
  value: string;
  use?: ProxyTelecomUse;
  rank?: number;
}

export interface Shc2AdiPolstConsent {
  resourceType: "Consent";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  status: "active";
  scope: Shc2AdiPolstCodeableConcept;
  category: Shc2AdiPolstCodeableConcept[];
  patient: Shc2AdiPolstReference;
  dateTime: IsoDate;
  performer?: [Shc2AdiPolstReference];
  policyRule: Shc2AdiPolstPolicyRule;
  provision: Shc2AdiPolstConsentProvision;
}

export interface Shc2AdiPolstPolicyRule {
  text: string;
}

export interface Shc2AdiPolstConsentProvision {
  type: "permit";
  period: Shc2AdiPolstPeriod;
  actor?: Shc2AdiPolstConsentActor[];
}

export interface Shc2AdiPolstConsentActor {
  role: Shc2AdiPolstCodeableConcept;
  reference: Shc2AdiPolstReference;
}

export interface Shc2AdiPolstOrder {
  resourceType: "ServiceRequest";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  status: "active";
  intent: OrderIntent;
  category: [Shc2AdiPolstCodeableConcept];
  doNotPerform?: boolean;
  code: Shc2AdiPolstCodeableConcept;
  orderDetail?: [Shc2AdiPolstCodeableConcept];
  subject: Shc2AdiPolstReference;
  authoredOn: IsoDate;
  requester?: Shc2AdiPolstReference;
  note?: [Shc2AdiPolstAnnotation];
}

export interface Shc2AdiPolstPreferenceObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  text?: Shc2AdiPolstNarrative;
  extension?: [Shc2AdiPolstEnclosedPreconditionExtension];
  status: "final";
  category: [Shc2AdiPolstCodeableConcept];
  code: Shc2AdiPolstCodeableConcept;
  subject: Shc2AdiPolstReference;
  effectiveDateTime: IsoDate;
  valueCodeableConcept?: Shc2AdiPolstCodeableConcept;
  valueString?: string;
}

export interface Shc2AdiPolstGoal {
  resourceType: "Goal";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  text?: Shc2AdiPolstNarrative;
  lifecycleStatus: GoalLifecycleStatus;
  category: [Shc2AdiPolstCodeableConcept];
  description: Shc2AdiPolstGoalDescription;
  subject: Shc2AdiPolstReference;
  expressedBy: Shc2AdiPolstReference;
}

export interface Shc2AdiPolstGoalDescription {
  extension?: [Shc2AdiPolstEnclosedPreconditionExtension];
  text: string;
}

export interface Shc2AdiPolstDocumentRevokeStatusExtension {
  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status";
  valueCode: AdiRevokeStatus;
}

export interface Shc2AdiPolstEnclosedPreconditionExtension {
  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension";
  valueCodeableConcept: Shc2AdiPolstCodeableConcept;
}

export interface Shc2AdiPolstPractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  identifier?: [Shc2AdiPolstIdentifier];
  name?: [Shc2AdiPolstTextHumanName];
  telecom?: [Shc2AdiPolstPhoneContactPoint];
  qualification?: [Shc2AdiPolstQualification];
}

export interface Shc2AdiPolstPhoneContactPoint {
  system: "phone";
  value: string;
}

export interface Shc2AdiPolstQualification {
  code: Shc2AdiPolstCodeableConcept;
}

export interface Shc2AdiPolstProvenance {
  resourceType: "Provenance";
  id?: FhirId;
  meta?: Shc2AdiPolstResourceMeta;
  target: [Shc2AdiPolstReference];
  recorded: FhirInstant;
  activity: Shc2AdiPolstCodeableConcept;
  agent: Shc2AdiPolstProvenanceAgent[];
  signature?: Shc2AdiPolstSignature[];
}

export interface Shc2AdiPolstProvenanceAgent {
  type: Shc2AdiPolstCodeableConcept;
  who: Shc2AdiPolstReferenceOrDisplay;
}

export interface Shc2AdiPolstSignature {
  type: [Shc2AdiPolstCoding];
  when: FhirInstant;
  who: Shc2AdiPolstReferenceOrDisplay;
}

export interface Shc2AdiPolstResourceMeta {
  profile: string[];
}

export interface Shc2AdiPolstReference {
  reference: string;
}

export interface Shc2AdiPolstReferenceOrDisplay {
  reference?: string;
  display?: string;
}

export interface Shc2AdiPolstIdentifier {
  system: string;
  value: string;
}

export interface Shc2AdiPolstCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2AdiPolstCodeableConcept {
  coding?: Shc2AdiPolstCoding[];
  text?: string;
}

export interface Shc2AdiPolstPeriod {
  start: IsoDate;
  end?: IsoDate;
}

export interface Shc2AdiPolstAnnotation {
  text: string;
}

export type AdministrativeGender = "male" | "female" | "other" | "unknown";

export type AttesterMode = "personal" | "professional";

export type ProxyTelecomSystem = "phone" | "email";

export type ProxyTelecomUse = "mobile" | "home";

export type OrderIntent = "order" | "directive";

export type GoalLifecycleStatus =
  | "proposed"
  | "planned"
  | "accepted"
  | "active"
  | "on-hold"
  | "completed"
  | "cancelled"
  | "rejected";

export type AdiRevokeStatus = "cancelled" | "entered-in-error" | "deprecated";

export type FhirId = string;

export type IsoDate = string;

export type FhirInstant = string;

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}
