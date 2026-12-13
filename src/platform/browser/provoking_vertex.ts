// Origin: Icaro
/**
 * Puts a WebGL2 context on the first-vertex provoking convention, when the
 * browser has WEBGL_provoking_vertex.
 *
 * GL takes a `flat` varying from a triangle's last vertex and Metal from its
 * first, so Chrome's ANGLE on Metal emulates GL's rule with an index buffer
 * it builds for each draw. Three.js's GLSL makes every integer varying flat
 * (the batch id of a BatchedMesh among them), and on a map whose world batch
 * holds millions of vertices (Ter Shibboleth's shib1 has 3.15 million), the
 * PVS's hundreds of draws a frame made those buffers grow by gigabytes a
 * second, until macOS ran out of memory. Three.js's WGSL already declares
 * flat varyings `@interpolate(flat, either)`, so no shader depends on which
 * vertex provokes, and the first-vertex rule draws the same picture.
 *
 * @module
 */

/** The part of three's WebGL backend this reads */
type GlBackendLike = { readonly gl?: WebGL2RenderingContext };

/**
 * Sets the first-vertex convention on the renderer's WebGL2 context. Does
 * nothing on WebGPU or where the extension is missing. Call it after
 * renderer.init() and again after the context is restored (GL state resets).
 * Returns whether it was set.
 */
export function glUseFirstVertexConvention(backend: unknown): boolean {
  const gl = (backend as GlBackendLike | null | undefined)?.gl;
  if (gl === undefined || gl === null) return false;
  const ext = gl.getExtension("WEBGL_provoking_vertex");
  if (ext === null) return false;
  ext.provokingVertexWEBGL(ext.FIRST_VERTEX_CONVENTION_WEBGL);
  return true;
}
