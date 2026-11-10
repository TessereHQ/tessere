// Manifests are read through @tessere/manifest, which the framework uses too,
// so that it can read them without the DSL component.
export {
  linkManifest,
  linkManifests,
  propertyOf,
  selectorsOf,
} from '@tessere/manifest';
export type {
  ComponentSelector,
  ExpressionTiming,
  IdRule,
  Manifest,
  ManifestSchema,
  ManifestType,
  SchemaOptions,
  TypeTable,
} from '@tessere/manifest';
