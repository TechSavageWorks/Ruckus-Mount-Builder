'use strict';
// Bambu Studio project 3MF: one object on one plate of a Bambu Lab X1 Carbon (0.4 nozzle, textured
// PEI plate), Bambu PLA Basic, 0.20 mm Standard, 4 walls, 10 % crosshatch, no brim, no supports.
// The settings are bambu/project_settings.json (Bambu Studio 2.9.2 project settings, one filament
// slot). The layout of every entry follows the project Bambu Studio itself writes and that the
// Fusion workflow's make_print_file.py reproduces. No G-code, no thumbnails, no account data.

const crypto = require('node:crypto');
const { createZip } = require('./zip.cjs');
const { checkPart } = require('./stl.cjs');

const SETTINGS = require('./bambu/project_settings.json');

const DEFAULT_NAME = 'Ruckus Mount - fold-open';
const DEFAULT_PLATE_NAME = 'Fold-open mount - prints standing, folds open';
const METADATA_NAME = 'Metadata/ruckus_mount_builder.json';
const OBJECT_PATH = '3D/Objects/object_1.model';

const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" '
  + 'xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" '
  + 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"';
const MODEL_HEAD = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS}>\n`;
const REL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
  + ' <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
  + ' <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n'
  + ' <Default Extension="png" ContentType="image/png"/>\n'
  + ' <Default Extension="gcode" ContentType="text/x.gcode"/>\n'
  + '</Types>';

function xmlEscape(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')   // not allowed in XML 1.0
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Shortest fixed-point form with 6 decimals (sub-micrometre), as Bambu Studio and make_print_file.py write.
function num(x) {
  const s = x.toFixed(6).replace(/\.?0+$/, '');
  return s === '-0' || s === '' ? '0' : s;
}

function rels(target) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
    + ` <Relationship Target="${target}" Id="rel-1" Type="${REL_TYPE}"/>\n`
    + '</Relationships>\n';
}

// The printer's bed from the settings: rectangle of printable_area, and printable_height.
function bedOf(settings) {
  const pts = settings.printable_area.map((p) => p.split('x').map(Number));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const min = [Math.min(...xs), Math.min(...ys)];
  const max = [Math.max(...xs), Math.max(...ys)];
  return { min, max, centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], height: Number(settings.printable_height) };
}

function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Where the part goes: its bounding box centred on the bed, lowest point on the bed (Z = 0). The
// mesh is stored centred on its own bounding box (as Bambu Studio stores objects) and the build
// item's transform moves it there. Translation only, never a rotation.
function placement(positions, bed) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  const centre = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  const size = [0, 1, 2].map((k) => hi[k] - lo[k]);
  const offset = [bed.centre[0], bed.centre[1], size[2] / 2];
  const eps = 1e-6;
  if (size[0] > bed.max[0] - bed.min[0] + eps || size[1] > bed.max[1] - bed.min[1] + eps || size[2] > bed.height + eps) {
    throw new Error(`The part (${num(size[0])} x ${num(size[1])} x ${num(size[2])} mm) does not fit the `
      + `${num(bed.max[0] - bed.min[0])} x ${num(bed.max[1] - bed.min[1])} x ${num(bed.height)} mm print volume`);
  }
  return { centre, size, offset };
}

function objectModel(positions, indices, centre, id) {
  const parts = [MODEL_HEAD, ' <metadata name="BambuStudio:3mfVersion">1</metadata>\n <resources>\n',
    `  <object id="${id}" p:UUID="${crypto.randomUUID()}" type="model">\n   <mesh>\n    <vertices>`];
  for (let i = 0; i < positions.length; i += 3) {
    parts.push(`<vertex x="${num(positions[i] - centre[0])}" y="${num(positions[i + 1] - centre[1])}" z="${num(positions[i + 2] - centre[2])}"/>`);
  }
  parts.push('</vertices>\n    <triangles>');
  for (let i = 0; i < indices.length; i += 3) {
    parts.push(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>`);
  }
  parts.push('</triangles>\n   </mesh>\n  </object>\n </resources>\n <build/>\n</model>\n');
  return parts.join('');
}

function toBambu3mf(part, options = {}) {
  const { positions, indices, triangleCount } = checkPart(part);
  const name = options.name == null || options.name === '' ? DEFAULT_NAME : String(options.name);
  const plateName = options.plateName == null ? DEFAULT_PLATE_NAME : String(options.plateName);
  const now = options.date || new Date();
  const settings = SETTINGS;
  const version = settings.version;                       // Bambu Studio version of the settings, 02.09.02.65
  const bed = bedOf(settings);
  const { centre, offset } = placement(positions, bed);

  const objectId = 1;                                     // the build object (one component)
  const meshId = 2;                                       // the mesh object in 3D/Objects/object_1.model
  const transform = `1 0 0 0 1 0 0 0 1 ${num(offset[0])} ${num(offset[1])} ${num(offset[2])}`;
  const day = localDate(now);
  const meta = [
    ['Application', `BambuStudio-${version}`],             // Bambu Studio loads the project settings only from its own projects
    ['BambuStudio:3mfVersion', '1'],
    ['CreationDate', day],
    ['ModificationDate', day],
    ['Title', name],
    ['Designer', ''],
    ['Description', ''],
    ['Copyright', ''],
    ['License', ''],
    ['Origin', ''],
  ];
  const model = MODEL_HEAD
    + meta.map(([k, v]) => ` <metadata name="${xmlEscape(k)}">${xmlEscape(v)}</metadata>\n`).join('')
    + ' <resources>\n'
    + `  <object id="${objectId}" p:UUID="${crypto.randomUUID()}" type="model">\n   <components>\n`
    + `    <component p:path="/${OBJECT_PATH}" objectid="${meshId}" p:UUID="${crypto.randomUUID()}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n`
    + '   </components>\n  </object>\n </resources>\n'
    + ` <build p:UUID="${crypto.randomUUID()}">\n`
    + `  <item objectid="${objectId}" p:UUID="${crypto.randomUUID()}" transform="${transform}" printable="1"/>\n`
    + ' </build>\n</model>\n';

  const n = xmlEscape(name);
  const modelSettings = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'
    + `  <object id="${objectId}">\n    <metadata key="name" value="${n}"/>\n    <metadata key="extruder" value="1"/>\n`
    + `    <metadata face_count="${triangleCount}"/>\n`
    + `    <part id="${meshId}" subtype="normal_part">\n      <metadata key="name" value="${n}"/>\n`
    + '      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n      <metadata key="extruder" value="1"/>\n'
    + `      <mesh_stat face_count="${triangleCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" `
    + 'facets_reversed="0" backwards_edges="0"/>\n    </part>\n  </object>\n'
    + `  <plate>\n    <metadata key="plater_id" value="1"/>\n    <metadata key="plater_name" value="${xmlEscape(plateName)}"/>\n`
    + '    <metadata key="locked" value="false"/>\n    <metadata key="filament_map_mode" value="Auto For Flush"/>\n'
    + `    <model_instance>\n      <metadata key="object_id" value="${objectId}"/>\n      <metadata key="instance_id" value="0"/>\n`
    + `      <metadata key="identify_id" value="${100 + objectId}"/>\n    </model_instance>\n  </plate>\n`
    + `  <assemble>\n   <assemble_item object_id="${objectId}" instance_id="0" transform="${transform}" offset="0 0 0" />\n  </assemble>\n`
    + '</config>\n';

  const sliceInfo = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <header>\n'
    + '    <header_item key="X-BBL-Client-Type" value="slicer"/>\n'
    + `    <header_item key="X-BBL-Client-Version" value="${xmlEscape(version)}"/>\n`
    + '  </header>\n</config>\n';

  // What this app needs to reopen the project later: the parameter values it was built from.
  const builder = {
    format: 1,
    app: 'Ruckus Mount Builder',
    appVersion: options.appVersion == null ? '' : String(options.appVersion),
    name,
    plateName,
    values: options.values || {},
  };

  return createZip([
    ['[Content_Types].xml', CONTENT_TYPES],
    ['_rels/.rels', rels('/3D/3dmodel.model')],
    ['3D/3dmodel.model', model],
    ['3D/_rels/3dmodel.model.rels', rels(`/${OBJECT_PATH}`)],
    [OBJECT_PATH, objectModel(positions, indices, centre, meshId)],
    ['Metadata/project_settings.config', JSON.stringify(settings, null, 4)],
    ['Metadata/model_settings.config', modelSettings],
    ['Metadata/slice_info.config', sliceInfo],
    [METADATA_NAME, `${JSON.stringify(builder, null, 2)}\n`],
  ], { date: now });
}

module.exports = { toBambu3mf, xmlEscape, DEFAULT_NAME, DEFAULT_PLATE_NAME, METADATA_NAME };
