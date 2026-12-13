// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { glUseFirstVertexConvention } from "../../../src/platform/browser/provoking_vertex.ts";

const FIRST = 0x8e4d;

function fakeGl(hasExtension) {
  const gl = { set: [] };
  gl.getExtension = (name) =>
    name === "WEBGL_provoking_vertex" && hasExtension ?
      {
        FIRST_VERTEX_CONVENTION_WEBGL: FIRST,
        provokingVertexWEBGL(mode) {
          gl.set.push(mode);
        },
      } :
      null;
  return gl;
}

Deno.test("a WebGL2 backend with WEBGL_provoking_vertex takes the first-vertex convention", () => {
  const gl = fakeGl(true);
  assertEqual(glUseFirstVertexConvention({ gl }), true);
  assertEqual(gl.set.length, 1);
  assertEqual(gl.set[0], FIRST);
});

Deno.test("nothing is set without the extension, on WebGPU or with no backend", () => {
  const gl = fakeGl(false);
  assertEqual(glUseFirstVertexConvention({ gl }), false);
  assertEqual(gl.set.length, 0);
  assertEqual(glUseFirstVertexConvention({ isWebGPUBackend: true }), false);
  assertEqual(glUseFirstVertexConvention(null), false);
  assertEqual(glUseFirstVertexConvention(undefined), false);
});
