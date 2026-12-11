import type { Manifest, ManifestSchema, ManifestType } from './Manifest';

// What a manifest leaves undocumented. Hover and completion show the
// `description` of each type and entry, so every one of them should have
// one, written for the authors of scripts (CORE-016, CORE-031).

const REF_PREFIX = '#/$defs/';

// Whether a property has a description of its own, or the definition its
// `$ref` names has one.
function isDescribed(schema: ManifestSchema, manifest: Manifest): boolean {
  if (schema.description !== undefined && schema.description.trim() !== '') {
    return true;
  }
  const ref = schema.$ref;
  const definition = ref?.startsWith(REF_PREFIX) === true ? manifest.$defs?.[ref.slice(REF_PREFIX.length)] : undefined;
  return definition?.description !== undefined && definition.description.trim() !== '';
}

// The properties of a schema without a description, and those of the
// objects inside them, as paths below `path`.
function undescribedProperties(schema: ManifestSchema | undefined, path: string, manifest: Manifest): string[] {
  const found: string[] = [];
  for (const [name, property] of Object.entries(schema?.properties ?? {})) {
    const at = `${path}.${name}`;
    if (!isDescribed(property, manifest)) {
      found.push(at);
    }
    found.push(...undescribedProperties(property, at, manifest));
    found.push(...undescribedProperties(property.items, at, manifest));
  }
  return found;
}

function undescribedTypes(types: Readonly<Record<string, ManifestType>>, prefix: string, manifest: Manifest): string[] {
  const found: string[] = [];
  for (const [name, type] of Object.entries(types)) {
    const path = `${prefix}${name}`;
    if (type.description === undefined || type.description.trim() === '') {
      found.push(path);
    }
    found.push(...undescribedProperties(type.schema, path, manifest));
    found.push(...undescribedTypes(type.types ?? {}, `${path}.`, manifest));
  }
  return found;
}

/**
 * The types and entries of a manifest that have no description, as paths
 * such as `HttpListener` or `HttpListener.Config.port`: every type, nested
 * types included, every property of a type's schema, and every property of
 * an object or of a list's objects inside one, and of the manifest's
 * `$defs`. A property whose `$ref` names a definition with a description is
 * described by it. Empty for a manifest that describes them all.
 */
export function undescribed(manifest: Manifest): string[] {
  return [
    ...undescribedTypes(manifest.types, '', manifest),
    ...Object.entries(manifest.$defs ?? {}).flatMap(([name, definition]) => [
      ...undescribedProperties(definition, `$defs.${name}`, manifest),
      ...undescribedProperties(definition.items, `$defs.${name}`, manifest),
    ]),
  ];
}
