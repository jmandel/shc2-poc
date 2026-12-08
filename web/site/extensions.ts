/**
 * extensions.ts — compatibility re-export shim.
 * Canonical registry & memoized measurement engine live in `tools/codec-catalog.ts`.
 */
export {
  EXTENSION_SPECS,
  measureExtensions,
  type ExtensionCodecSpec,
  type ExtensionSampleSpec,
  type MeasuredExtensionCodec,
  type MeasuredExtensionSample,
} from "../../tools/codec-catalog.ts";
