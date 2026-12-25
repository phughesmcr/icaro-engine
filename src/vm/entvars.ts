/**
 * EntVars: an edict's fields that both the engine and QuakeC know (progdefs.h's
 * entvars_t) as accessors over the edict's words, with the table of their
 * names and offsets. GlobalVars, the other half of progdefs.h, is progdefs.ts.
 *
 * Origin: WinQuake/progdefs.h; WinQuake/progdefs.q1
 *
 * @module
 */

import type { ProgdefsType } from "./progdefs.ts";
import type { EdictFieldAccessor } from "./progs.ts";

type EntVarRow = readonly [
  name: string,
  offset: number,
  slots: 1 | 3,
  type: ProgdefsType,
];

// EntVars field definitions
// These define the offsets within each edict's field data.
// Each edict has progs.entityfields worth of int/float data.
// vec3 fields occupy 3 consecutive slots.
//
// The offsets here are sequential from 0, matching C struct layout.
export const entVarsFields = [
  ["modelindex", 0, 1, "float"],
  ["absmin", 1, 3, "vec3"],
  ["absmax", 4, 3, "vec3"],
  ["ltime", 7, 1, "float"],
  ["movetype", 8, 1, "float"],
  ["solid", 9, 1, "float"],
  ["origin", 10, 3, "vec3"],
  ["oldorigin", 13, 3, "vec3"],
  ["velocity", 16, 3, "vec3"],
  ["angles", 19, 3, "vec3"],
  ["avelocity", 22, 3, "vec3"],
  ["punchangle", 25, 3, "vec3"],
  ["classname", 28, 1, "string"],
  ["model", 29, 1, "string"],
  ["frame", 30, 1, "float"],
  ["skin", 31, 1, "float"],
  ["effects", 32, 1, "float"],
  ["mins", 33, 3, "vec3"],
  ["maxs", 36, 3, "vec3"],
  ["size", 39, 3, "vec3"],
  ["touch", 42, 1, "func"],
  ["use", 43, 1, "func"],
  ["think", 44, 1, "func"],
  ["blocked", 45, 1, "func"],
  ["nextthink", 46, 1, "float"],
  ["groundentity", 47, 1, "int"],
  ["health", 48, 1, "float"],
  ["frags", 49, 1, "float"],
  ["weapon", 50, 1, "float"],
  ["weaponmodel", 51, 1, "string"],
  ["weaponframe", 52, 1, "float"],
  ["currentammo", 53, 1, "float"],
  ["ammo_shells", 54, 1, "float"],
  ["ammo_nails", 55, 1, "float"],
  ["ammo_rockets", 56, 1, "float"],
  ["ammo_cells", 57, 1, "float"],
  ["items", 58, 1, "float"],
  ["takedamage", 59, 1, "float"],
  ["chain", 60, 1, "int"],
  ["deadflag", 61, 1, "float"],
  ["view_ofs", 62, 3, "vec3"],
  ["button0", 65, 1, "float"],
  ["button1", 66, 1, "float"],
  ["button2", 67, 1, "float"],
  ["impulse", 68, 1, "float"],
  ["fixangle", 69, 1, "float"],
  ["v_angle", 70, 3, "vec3"],
  ["idealpitch", 73, 1, "float"],
  ["netname", 74, 1, "string"],
  ["enemy", 75, 1, "int"],
  ["flags", 76, 1, "float"],
  ["colormap", 77, 1, "float"],
  ["team", 78, 1, "float"],
  ["max_health", 79, 1, "float"],
  ["teleport_time", 80, 1, "float"],
  ["armortype", 81, 1, "float"],
  ["armorvalue", 82, 1, "float"],
  ["waterlevel", 83, 1, "float"],
  ["watertype", 84, 1, "float"],
  ["ideal_yaw", 85, 1, "float"],
  ["yaw_speed", 86, 1, "float"],
  ["aiment", 87, 1, "int"],
  ["goalentity", 88, 1, "int"],
  ["spawnflags", 89, 1, "float"],
  ["target", 90, 1, "string"],
  ["targetname", 91, 1, "string"],
  ["dmg_take", 92, 1, "float"],
  ["dmg_save", 93, 1, "float"],
  ["dmg_inflictor", 94, 1, "int"],
  ["owner", 95, 1, "int"],
  ["movedir", 96, 3, "vec3"],
  ["message", 99, 1, "string"],
  ["sounds", 100, 1, "float"],
  ["noise", 101, 1, "string"],
  ["noise1", 102, 1, "string"],
  ["noise2", 103, 1, "string"],
  ["noise3", 104, 1, "string"],
] as const satisfies readonly EntVarRow[];

// EntVars field count (number of int/float slots the known fields occupy)
export const ENTVARS_COUNT = 105;

// EntVars - proxy for accessing entity variable fields
// backed by the edict's fields array (Int32Array / Float32Array overlay)
/** @see WinQuake/progdefs.q1 entvars_t */
export class EntVars {
  declare _fields: EdictFieldAccessor;

  constructor(fields: EdictFieldAccessor) {
    // fields is a prGlobals-like accessor for this edict's field data
    this._fields = fields;
  }

  get modelindex(): number {
    return this._fields.getFloat(0);
  }
  set modelindex(v: number) {
    this._fields.setFloat(0, v);
  }

  get absmin(): Float32Array {
    return this._fields.getVector(1);
  }
  set absmin(v: ArrayLike<number>) {
    this._fields.setVector(1, v);
  }

  get absmax(): Float32Array {
    return this._fields.getVector(4);
  }
  set absmax(v: ArrayLike<number>) {
    this._fields.setVector(4, v);
  }

  get ltime(): number {
    return this._fields.getFloat(7);
  }
  set ltime(v: number) {
    this._fields.setFloat(7, v);
  }

  get movetype(): number {
    return this._fields.getFloat(8);
  }
  set movetype(v: number) {
    this._fields.setFloat(8, v);
  }

  get solid(): number {
    return this._fields.getFloat(9);
  }
  set solid(v: number) {
    this._fields.setFloat(9, v);
  }

  get origin(): Float32Array {
    return this._fields.getVector(10);
  }
  set origin(v: ArrayLike<number>) {
    this._fields.setVector(10, v);
  }

  get oldorigin(): Float32Array {
    return this._fields.getVector(13);
  }
  set oldorigin(v: ArrayLike<number>) {
    this._fields.setVector(13, v);
  }

  get velocity(): Float32Array {
    return this._fields.getVector(16);
  }
  set velocity(v: ArrayLike<number>) {
    this._fields.setVector(16, v);
  }

  get angles(): Float32Array {
    return this._fields.getVector(19);
  }
  set angles(v: ArrayLike<number>) {
    this._fields.setVector(19, v);
  }

  get avelocity(): Float32Array {
    return this._fields.getVector(22);
  }
  set avelocity(v: ArrayLike<number>) {
    this._fields.setVector(22, v);
  }

  get punchangle(): Float32Array {
    return this._fields.getVector(25);
  }
  set punchangle(v: ArrayLike<number>) {
    this._fields.setVector(25, v);
  }

  get classname(): number {
    return this._fields.getInt32(28);
  }
  set classname(v: number) {
    this._fields.setInt32(28, v);
  }

  get model(): number {
    return this._fields.getInt32(29);
  }
  set model(v: number) {
    this._fields.setInt32(29, v);
  }

  get frame(): number {
    return this._fields.getFloat(30);
  }
  set frame(v: number) {
    this._fields.setFloat(30, v);
  }

  get skin(): number {
    return this._fields.getFloat(31);
  }
  set skin(v: number) {
    this._fields.setFloat(31, v);
  }

  get effects(): number {
    return this._fields.getFloat(32);
  }
  set effects(v: number) {
    this._fields.setFloat(32, v);
  }

  get mins(): Float32Array {
    return this._fields.getVector(33);
  }
  set mins(v: ArrayLike<number>) {
    this._fields.setVector(33, v);
  }

  get maxs(): Float32Array {
    return this._fields.getVector(36);
  }
  set maxs(v: ArrayLike<number>) {
    this._fields.setVector(36, v);
  }

  get size(): Float32Array {
    return this._fields.getVector(39);
  }
  set size(v: ArrayLike<number>) {
    this._fields.setVector(39, v);
  }

  get touch(): number {
    return this._fields.getInt32(42);
  }
  set touch(v: number) {
    this._fields.setInt32(42, v);
  }

  get use(): number {
    return this._fields.getInt32(43);
  }
  set use(v: number) {
    this._fields.setInt32(43, v);
  }

  get think(): number {
    return this._fields.getInt32(44);
  }
  set think(v: number) {
    this._fields.setInt32(44, v);
  }

  get blocked(): number {
    return this._fields.getInt32(45);
  }
  set blocked(v: number) {
    this._fields.setInt32(45, v);
  }

  get nextthink(): number {
    return this._fields.getFloat(46);
  }
  set nextthink(v: number) {
    this._fields.setFloat(46, v);
  }

  get groundentity(): number {
    return this._fields.getInt32(47);
  }
  set groundentity(v: number) {
    this._fields.setInt32(47, v);
  }

  get health(): number {
    return this._fields.getFloat(48);
  }
  set health(v: number) {
    this._fields.setFloat(48, v);
  }

  get frags(): number {
    return this._fields.getFloat(49);
  }
  set frags(v: number) {
    this._fields.setFloat(49, v);
  }

  get weapon(): number {
    return this._fields.getFloat(50);
  }
  set weapon(v: number) {
    this._fields.setFloat(50, v);
  }

  get weaponmodel(): number {
    return this._fields.getInt32(51);
  }
  set weaponmodel(v: number) {
    this._fields.setInt32(51, v);
  }

  get weaponframe(): number {
    return this._fields.getFloat(52);
  }
  set weaponframe(v: number) {
    this._fields.setFloat(52, v);
  }

  get currentammo(): number {
    return this._fields.getFloat(53);
  }
  set currentammo(v: number) {
    this._fields.setFloat(53, v);
  }

  get ammo_shells(): number {
    return this._fields.getFloat(54);
  }
  set ammo_shells(v: number) {
    this._fields.setFloat(54, v);
  }

  get ammo_nails(): number {
    return this._fields.getFloat(55);
  }
  set ammo_nails(v: number) {
    this._fields.setFloat(55, v);
  }

  get ammo_rockets(): number {
    return this._fields.getFloat(56);
  }
  set ammo_rockets(v: number) {
    this._fields.setFloat(56, v);
  }

  get ammo_cells(): number {
    return this._fields.getFloat(57);
  }
  set ammo_cells(v: number) {
    this._fields.setFloat(57, v);
  }

  get items(): number {
    return this._fields.getFloat(58);
  }
  set items(v: number) {
    this._fields.setFloat(58, v);
  }

  get takedamage(): number {
    return this._fields.getFloat(59);
  }
  set takedamage(v: number) {
    this._fields.setFloat(59, v);
  }

  get chain(): number {
    return this._fields.getInt32(60);
  }
  set chain(v: number) {
    this._fields.setInt32(60, v);
  }

  get deadflag(): number {
    return this._fields.getFloat(61);
  }
  set deadflag(v: number) {
    this._fields.setFloat(61, v);
  }

  get view_ofs(): Float32Array {
    return this._fields.getVector(62);
  }
  set view_ofs(v: ArrayLike<number>) {
    this._fields.setVector(62, v);
  }

  get button0(): number {
    return this._fields.getFloat(65);
  }
  set button0(v: number) {
    this._fields.setFloat(65, v);
  }

  get button1(): number {
    return this._fields.getFloat(66);
  }
  set button1(v: number) {
    this._fields.setFloat(66, v);
  }

  get button2(): number {
    return this._fields.getFloat(67);
  }
  set button2(v: number) {
    this._fields.setFloat(67, v);
  }

  get impulse(): number {
    return this._fields.getFloat(68);
  }
  set impulse(v: number) {
    this._fields.setFloat(68, v);
  }

  get fixangle(): number {
    return this._fields.getFloat(69);
  }
  set fixangle(v: number) {
    this._fields.setFloat(69, v);
  }

  get v_angle(): Float32Array {
    return this._fields.getVector(70);
  }
  set v_angle(v: ArrayLike<number>) {
    this._fields.setVector(70, v);
  }

  get idealpitch(): number {
    return this._fields.getFloat(73);
  }
  set idealpitch(v: number) {
    this._fields.setFloat(73, v);
  }

  get netname(): number {
    return this._fields.getInt32(74);
  }
  set netname(v: number) {
    this._fields.setInt32(74, v);
  }

  get enemy(): number {
    return this._fields.getInt32(75);
  }
  set enemy(v: number) {
    this._fields.setInt32(75, v);
  }

  get flags(): number {
    return this._fields.getFloat(76);
  }
  set flags(v: number) {
    this._fields.setFloat(76, v);
  }

  get colormap(): number {
    return this._fields.getFloat(77);
  }
  set colormap(v: number) {
    this._fields.setFloat(77, v);
  }

  get team(): number {
    return this._fields.getFloat(78);
  }
  set team(v: number) {
    this._fields.setFloat(78, v);
  }

  get max_health(): number {
    return this._fields.getFloat(79);
  }
  set max_health(v: number) {
    this._fields.setFloat(79, v);
  }

  get teleport_time(): number {
    return this._fields.getFloat(80);
  }
  set teleport_time(v: number) {
    this._fields.setFloat(80, v);
  }

  get armortype(): number {
    return this._fields.getFloat(81);
  }
  set armortype(v: number) {
    this._fields.setFloat(81, v);
  }

  get armorvalue(): number {
    return this._fields.getFloat(82);
  }
  set armorvalue(v: number) {
    this._fields.setFloat(82, v);
  }

  get waterlevel(): number {
    return this._fields.getFloat(83);
  }
  set waterlevel(v: number) {
    this._fields.setFloat(83, v);
  }

  get watertype(): number {
    return this._fields.getFloat(84);
  }
  set watertype(v: number) {
    this._fields.setFloat(84, v);
  }

  get ideal_yaw(): number {
    return this._fields.getFloat(85);
  }
  set ideal_yaw(v: number) {
    this._fields.setFloat(85, v);
  }

  get yaw_speed(): number {
    return this._fields.getFloat(86);
  }
  set yaw_speed(v: number) {
    this._fields.setFloat(86, v);
  }

  get aiment(): number {
    return this._fields.getInt32(87);
  }
  set aiment(v: number) {
    this._fields.setInt32(87, v);
  }

  get goalentity(): number {
    return this._fields.getInt32(88);
  }
  set goalentity(v: number) {
    this._fields.setInt32(88, v);
  }

  get spawnflags(): number {
    return this._fields.getFloat(89);
  }
  set spawnflags(v: number) {
    this._fields.setFloat(89, v);
  }

  get target(): number {
    return this._fields.getInt32(90);
  }
  set target(v: number) {
    this._fields.setInt32(90, v);
  }

  get targetname(): number {
    return this._fields.getInt32(91);
  }
  set targetname(v: number) {
    this._fields.setInt32(91, v);
  }

  get dmg_take(): number {
    return this._fields.getFloat(92);
  }
  set dmg_take(v: number) {
    this._fields.setFloat(92, v);
  }

  get dmg_save(): number {
    return this._fields.getFloat(93);
  }
  set dmg_save(v: number) {
    this._fields.setFloat(93, v);
  }

  get dmg_inflictor(): number {
    return this._fields.getInt32(94);
  }
  set dmg_inflictor(v: number) {
    this._fields.setInt32(94, v);
  }

  get owner(): number {
    return this._fields.getInt32(95);
  }
  set owner(v: number) {
    this._fields.setInt32(95, v);
  }

  get movedir(): Float32Array {
    return this._fields.getVector(96);
  }
  set movedir(v: ArrayLike<number>) {
    this._fields.setVector(96, v);
  }

  get message(): number {
    return this._fields.getInt32(99);
  }
  set message(v: number) {
    this._fields.setInt32(99, v);
  }

  get sounds(): number {
    return this._fields.getFloat(100);
  }
  set sounds(v: number) {
    this._fields.setFloat(100, v);
  }

  get noise(): number {
    return this._fields.getInt32(101);
  }
  set noise(v: number) {
    this._fields.setInt32(101, v);
  }

  get noise1(): number {
    return this._fields.getInt32(102);
  }
  set noise1(v: number) {
    this._fields.setInt32(102, v);
  }

  get noise2(): number {
    return this._fields.getInt32(103);
  }
  set noise2(v: number) {
    this._fields.setInt32(103, v);
  }

  get noise3(): number {
    return this._fields.getInt32(104);
  }
  set noise3(v: number) {
    this._fields.setInt32(104, v);
  }
}
