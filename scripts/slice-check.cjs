#!/usr/bin/env node
'use strict';
// Local check (not CI, needs Bambu Studio): slice an exported project 3MF with Bambu Studio's own
// command line, the way make_print_file.py does, to prove Bambu Studio accepts it.
//
//   node scripts/slice-check.cjs <file.3mf>
//
// Runs bambu-studio.exe --slice 0 --export-3mf <temp out> <file.3mf>, checks the exit code and that
// the sliced output holds plate G-code, prints the estimated print time and filament weight, then
// deletes the temporary output. Set BAMBU_STUDIO to use another bambu-studio.exe.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readZip } = require('../app/core/zip.cjs');

const BAMBU = process.env.BAMBU_STUDIO || 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe';

function attr(xml, key) {
  const m = xml.match(new RegExp(`key="${key}"\\s+value="([^"]*)"`));
  return m ? m[1] : null;
}

function main(argv) {
  const input = argv[0];
  if (!input) {
    console.error('usage: node scripts/slice-check.cjs <file.3mf>');
    return 2;
  }
  const project = path.resolve(input);
  if (!fs.existsSync(project)) { console.error(`not found: ${project}`); return 2; }
  if (!fs.existsSync(BAMBU)) { console.error(`Bambu Studio not found: ${BAMBU} (set BAMBU_STUDIO)`); return 2; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rmb-slice-'));
  const out = path.join(tmp, 'sliced.3mf');
  try {
    const started = Date.now();
    // cwd = the temp folder, so the slicer's own result.json goes there and is removed with it.
    const run = spawnSync(BAMBU, ['--slice', '0', '--export-3mf', out, project],
      { cwd: tmp, encoding: 'utf8', timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (run.error) { console.error(`could not run Bambu Studio: ${run.error.message}`); return 1; }
    console.log(`bambu-studio exit code: ${run.status} (${seconds} s)`);
    const result = path.join(tmp, 'result.json');
    if (fs.existsSync(result)) {
      try {
        const r = JSON.parse(fs.readFileSync(result, 'utf8'));
        console.log(`slicer result: ${r.error_string || '(no message)'} (return code ${r.return_code})`);
      } catch { /* not JSON: ignore */ }
    }
    if (run.status !== 0) {
      const tail = `${run.stdout || ''}${run.stderr || ''}`.trim().split(/\r?\n/).slice(-20).join('\n');
      if (tail) console.error(tail);
      console.error('FAIL: Bambu Studio did not slice the project');
      return 1;
    }
    if (!fs.existsSync(out)) { console.error('FAIL: Bambu Studio wrote no sliced 3MF'); return 1; }

    const entries = readZip(fs.readFileSync(out));
    const gcode = entries.get('Metadata/plate_1.gcode');
    if (!gcode || gcode.length === 0) { console.error('FAIL: the sliced 3MF has no Metadata/plate_1.gcode'); return 1; }
    const info = entries.get('Metadata/slice_info.config');
    if (!info) { console.error('FAIL: the sliced 3MF has no Metadata/slice_info.config'); return 1; }
    const xml = info.toString('utf8');
    const secs = Number(attr(xml, 'prediction'));
    const grams = Number(attr(xml, 'weight'));
    const warnings = xml.match(/<warning\b[^>]*\/>/g) || [];
    const filament = (xml.match(/<filament\b[^>]*\/>/) || [''])[0];
    const settings = entries.get('Metadata/project_settings.config');
    const ps = settings ? JSON.parse(settings.toString('utf8')) : {};

    console.log(`plate G-code: Metadata/plate_1.gcode, ${(gcode.length / 1024).toFixed(0)} KB, `
      + `${(gcode.toString('latin1').match(/^; CHANGE_LAYER/gm) || []).length} layers`);
    console.log(`print time: ${Math.floor(secs / 60)} min ${secs % 60} s (${secs} s)`);
    console.log(`filament: ${grams.toFixed(2)} g${filament ? ` (${(filament.match(/type="([^"]*)"/) || [])[1]}, ${(filament.match(/used_m="([^"]*)"/) || [])[1]} m)` : ''}`);
    console.log(`profiles: ${ps.printer_settings_id} | ${ps.print_settings_id} | ${ps.filament_settings_id} | ${ps.curr_bed_type}`);
    console.log(`slicer warnings: ${warnings.length ? warnings.join(' ') : 'none'}`);
    if (!(secs > 0) || !(grams > 0)) { console.error('FAIL: no print time or filament weight in slice_info'); return 1; }
    console.log('OK');
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

process.exitCode = main(process.argv.slice(2));
