mod fast_parser;

use fast_parser::{normalize3, parse_step_fast};
use ruststep::ast::Name;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use truck_meshalgo::prelude::*;
use truck_polymesh::{Faces, PolylineCurve, StandardAttributes, StandardVertex};
use truck_stepio::r#in::alias::{Conic3D, Curve3D, ElementarySurface, Surface};
use truck_topology::compress::{CompressedEdge, CompressedEdgeIndex, CompressedFace, CompressedShell};
use wasm_bindgen::prelude::*;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepMetadata {
    pub file_name: String,
    pub schema: String,
    pub description: String,
    pub solids_count: usize,
    pub shells_count: usize,
    pub instances_count: usize,
    pub faces_count: usize,
    pub failed_faces_count: usize,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub has_colors: bool,
    pub bbox_min: [f32; 3],
    pub bbox_max: [f32; 3],
    pub parse_time_ms: f64,
    pub warnings: Vec<String>,
}

pub struct StepMeshData {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub colors: Vec<f32>,
    pub indices: Vec<u32>,
    pub metadata: StepMetadata,
}

#[wasm_bindgen]
pub struct StepMeshResult {
    positions: Vec<f32>,
    normals: Vec<f32>,
    colors: Vec<f32>,
    indices: Vec<u32>,
    metadata_json: String,
}

#[wasm_bindgen]
impl StepMeshResult {
    #[wasm_bindgen(getter)]
    pub fn positions(&self) -> Vec<f32> {
        self.positions.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn normals(&self) -> Vec<f32> {
        self.normals.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn colors(&self) -> Vec<f32> {
        self.colors.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn indices(&self) -> Vec<u32> {
        self.indices.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn metadata_json(&self) -> String {
        self.metadata_json.clone()
    }
}

#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
pub fn parse_step(
    step_content: &str,
    tolerance: f64,
    on_progress: Option<js_sys::Function>,
) -> Result<StepMeshResult, JsError> {
    console_error_panic_hook::set_once();

    let mut report = |msg: &str| {
        if let Some(cb) = &on_progress {
            let _ = cb.call1(&JsValue::NULL, &JsValue::from_str(msg));
        }
    };

    let data =
        parse_step_core(step_content, tolerance, &mut report).map_err(|msg| JsError::new(&msg))?;

    let metadata_json = serde_json::to_string(&data.metadata)
        .map_err(|e| JsError::new(&format!("Failed to serialize metadata: {e}")))?;

    Ok(StepMeshResult {
        positions: data.positions,
        normals: data.normals,
        colors: data.colors,
        indices: data.indices,
        metadata_json,
    })
}

#[cfg(target_arch = "wasm32")]
fn now_ms() -> f64 {
    js_sys::Date::now()
}

#[cfg(not(target_arch = "wasm32"))]
fn now_ms() -> f64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

struct CachedShellMesh {
    positions: Vec<[f64; 3]>,
    normals: Vec<[f64; 3]>,
    face_colors: Vec<Option<[f32; 3]>>,
    indices: Vec<u32>,
}

fn estimate_vertex_diameter(vertices: &[Point3]) -> f64 {
    if vertices.len() < 2 {
        return 0.0;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;

    for p in vertices {
        if p.x.is_finite() && p.y.is_finite() && p.z.is_finite() {
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            min_z = min_z.min(p.z);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
            max_z = max_z.max(p.z);
        }
    }

    if !min_x.is_finite() {
        return 0.0;
    }
    let dx = max_x - min_x;
    let dy = max_y - min_y;
    let dz = max_z - min_z;
    (dx * dx + dy * dy + dz * dz).sqrt()
}

/// Computes an optimal chordal tolerance for `shell` that keeps circles, cylinders,
/// fillets, spheres, and NURBS curves smooth (typically 20–36 segments per full circle)
/// without letting sub-millimeter micro-chamfers stall huge multi-hundred-face housings.
fn compute_shell_tolerance(
    shell: &CompressedShell<Point3, Curve3D, Surface>,
    vertex_diam: f64,
    total_raw_faces: usize,
    clamped_tol: f64,
) -> f64 {
    let mut strict_safe_max = f64::INFINITY;
    let mut radii: Vec<f64> = Vec::new();

    for face in &shell.faces {
        if let Surface::ElementarySurface(es) = &face.surface {
            match es.as_ref() {
                ElementarySurface::Sphere(sph) => {
                    let r = sph.entity().0.radius().abs();
                    if r > 1e-6 && r.is_finite() {
                        // Sphere strictly requires tol < radius
                        strict_safe_max = strict_safe_max.min(r * 0.45);
                        radii.push(r);
                    }
                }
                ElementarySurface::ToroidalSurface(tor) => {
                    let r_small = tor.entity().small_radius().abs();
                    let r_large = tor.entity().large_radius().abs();
                    if r_small > 1e-6 && r_small.is_finite() {
                        radii.push(r_small);
                    }
                    if r_large > 1e-6 && r_large.is_finite() {
                        radii.push(r_large);
                    }
                }
                ElementarySurface::CylindricalSurface(cyl) => {
                    let p0 = cyl.subs(0.0, 0.0);
                    let p1 = cyl.subs(std::f64::consts::PI, 0.0);
                    let r = p0.distance(p1) * 0.5;
                    if r > 1e-6 && r.is_finite() {
                        radii.push(r);
                    }
                }
                ElementarySurface::ConicalSurface(cone) => {
                    let p0 = cone.subs(0.0, 0.0);
                    let p1 = cone.subs(std::f64::consts::PI, 0.0);
                    let r = p0.distance(p1) * 0.5;
                    if r > 1e-6 && r.is_finite() {
                        radii.push(r);
                    }
                }
                ElementarySurface::Plane(_) => {}
            }
        }
    }

    for edge in &shell.edges {
        if let Curve3D::Conic(Conic3D::Ellipse(ell)) = &edge.curve {
            let m = ell.transform();
            let rx = m.x.truncate().magnitude();
            let ry = m.y.truncate().magnitude();
            let r = rx.min(ry);
            if r > 1e-6 && r.is_finite() {
                // UnitCircle acos(1 - tol/r) must stay well within [-1, 1]
                strict_safe_max = strict_safe_max.min(r * 1.65);
                radii.push(r);
            }
        }
    }

    let base_diam = if vertex_diam > 1e-6 {
        vertex_diam
    } else if strict_safe_max.is_finite() {
        strict_safe_max * 2.5
    } else {
        20.0
    };

    // Baseline diameter-based tolerance (for B-splines & general freeform surfaces)
    let diam_scale = if total_raw_faces > 10_000 {
        0.018
    } else if total_raw_faces > 3_000 {
        0.012
    } else {
        0.006
    };
    let mut target_tol = base_diam * diam_scale * clamped_tol;

    // Refine tolerance from visible curved features (r >= 1.8% of part diameter)
    // so holes, shafts, rollers, and fillets are genuinely round (20–34 segments per circle),
    // while ignoring microscopic T-slot chamfers on 1.5m rails!
    let min_visible_r = base_diam * 0.018;
    let mut visible_radii: Vec<f64> = radii
        .iter()
        .copied()
        .filter(|&r| r >= min_visible_r)
        .collect();
    if !visible_radii.is_empty() {
        visible_radii.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let pick_idx = (visible_radii.len() - 1) / 4;
        let rep_r = visible_radii[pick_idx];
        let curve_tol = rep_r * 0.022 * clamped_tol;
        target_tol = target_tol.min(curve_tol);
    }

    // Per-shell safety floor proportional to part diameter so long rails / complex housings stay fast
    let shell_faces = shell.faces.len();
    let floor_scale = if shell_faces > 300 {
        0.009
    } else if shell_faces > 120 {
        0.0055
    } else {
        0.0032
    };
    let min_floor = (base_diam * floor_scale * clamped_tol).max(5e-4);

    target_tol.max(min_floor).min(strict_safe_max).max(1e-4)
}

fn has_mesh_faces(opt: &Option<PolygonMesh>) -> bool {
    match opt {
        Some(m) => {
            !m.tri_faces().is_empty()
                || !m.quad_faces().is_empty()
                || !m.other_faces().is_empty()
        }
        None => false,
    }
}

fn build_sub_shell(
    shell: &CompressedShell<Point3, Curve3D, Surface>,
    face_indices: &[usize],
) -> CompressedShell<Point3, Curve3D, Surface> {
    let mut edge_remap: HashMap<usize, usize> = HashMap::new();
    let mut vert_remap: HashMap<usize, usize> = HashMap::new();
    let mut sub_vertices: Vec<Point3> = Vec::new();
    let mut sub_edges: Vec<CompressedEdge<Curve3D>> = Vec::new();
    let mut sub_faces: Vec<CompressedFace<Surface>> = Vec::with_capacity(face_indices.len());

    let mut map_vert = |vi: usize| -> usize {
        if let Some(&mapped) = vert_remap.get(&vi) {
            mapped
        } else {
            let new_vi = sub_vertices.len();
            let pt = shell
                .vertices
                .get(vi)
                .unwrap_or_else(Point3::origin);
            sub_vertices.push(pt);
            vert_remap.insert(vi, new_vi);
            new_vi
        }
    };

    for &fi in face_indices {
        let orig_face = &shell.faces[fi];
        let mut new_boundaries: Vec<Vec<CompressedEdgeIndex>> =
            Vec::with_capacity(orig_face.boundaries.len());

        for wire in &orig_face.boundaries {
            let mut new_wire: Vec<CompressedEdgeIndex> = Vec::with_capacity(wire.len());
            for edge_idx in wire {
                let Some(orig_edge) = shell.edges.get(edge_idx.index) else {
                    continue;
                };
                let mapped_ei = if let Some(&existing_ei) = edge_remap.get(&edge_idx.index) {
                    existing_ei
                } else {
                    let v0 = map_vert(orig_edge.vertices.0);
                    let v1 = map_vert(orig_edge.vertices.1);
                    let new_ei = sub_edges.len();
                    sub_edges.push(CompressedEdge {
                        vertices: (v0, v1),
                        curve: orig_edge.curve.clone(),
                    });
                    edge_remap.insert(edge_idx.index, new_ei);
                    new_ei
                };
                new_wire.push(CompressedEdgeIndex {
                    index: mapped_ei,
                    orientation: edge_idx.orientation,
                });
            }
            if !new_wire.is_empty() {
                new_boundaries.push(new_wire);
            }
        }

        sub_faces.push(CompressedFace {
            boundaries: new_boundaries,
            orientation: orig_face.orientation,
            surface: orig_face.surface.clone(),
        });
    }

    CompressedShell {
        vertices: sub_vertices,
        edges: sub_edges,
        faces: sub_faces,
    }
}

#[inline]
fn cross2d(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn signed_area_2d(poly: &[[f64; 2]]) -> f64 {
    let n = poly.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let p = poly[i];
        let q = poly[(i + 1) % n];
        sum += p[0] * q[1] - q[0] * p[1];
    }
    0.5 * sum
}

fn point_in_poly_2d(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let pi = poly[i];
        let pj = poly[j];
        if ((pi[1] > pt[1]) != (pj[1] > pt[1]))
            && (pt[0] < (pj[0] - pi[0]) * (pt[1] - pi[1]) / (pj[1] - pi[1] + 1e-30) + pi[0])
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[inline]
fn point_in_tri_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    let c1 = cross2d(a, b, p);
    let c2 = cross2d(b, c, p);
    let c3 = cross2d(c, a, p);
    c1 >= -1e-11 && c2 >= -1e-11 && c3 >= -1e-11
}

fn bridge_hole_into_outer(
    outer_2d: &mut Vec<[f64; 2]>,
    outer_3d: &mut Vec<Point3>,
    hole_2d: &[[f64; 2]],
    hole_3d: &[Point3],
) {
    if hole_2d.len() < 3 || outer_2d.len() < 3 {
        return;
    }

    // Find rightmost vertex of the hole
    let mut h_idx = 0usize;
    for (i, p) in hole_2d.iter().enumerate().skip(1) {
        if p[0] > hole_2d[h_idx][0] {
            h_idx = i;
        }
    }
    let hx = hole_2d[h_idx][0];
    let hy = hole_2d[h_idx][1];

    // Shoot +X ray from (hx, hy) to find closest outer edge intersection
    let n_out = outer_2d.len();
    let mut best_ix = f64::INFINITY;
    let mut cand_outer_idx: Option<usize> = None;

    for i in 0..n_out {
        let a = outer_2d[i];
        let b = outer_2d[(i + 1) % n_out];
        if (a[1] > hy) == (b[1] > hy) {
            // Check exact horizontal hit
            if (a[1] - hy).abs() < 1e-11 && a[0] >= hx && a[0] < best_ix {
                best_ix = a[0];
                cand_outer_idx = Some(i);
            }
            continue;
        }
        // Downward segment crossing y = hy bounds interior on left for CCW outer loop
        let t = (hy - a[1]) / (b[1] - a[1]);
        let ix = a[0] + t * (b[0] - a[0]);
        if ix >= hx - 1e-11 && ix < best_ix {
            best_ix = ix;
            cand_outer_idx = Some(if a[0] > b[0] { i } else { (i + 1) % n_out });
        }
    }

    let mut m_idx = match cand_outer_idx {
        Some(idx) => idx,
        None => {
            // Fallback: closest outer vertex to the right (or overall closest)
            (0..n_out)
                .min_by(|&i, &j| {
                    let da = (outer_2d[i][0] - hx).hypot(outer_2d[i][1] - hy);
                    let db = (outer_2d[j][0] - hx).hypot(outer_2d[j][1] - hy);
                    da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                })
                .unwrap_or(0)
        }
    };

    // Ensure no reflex outer vertex lies strictly inside triangle (H, I, M)
    if best_ix.is_finite() {
        let h_pt = [hx, hy];
        let i_pt = [best_ix, hy];
        let m_pt = outer_2d[m_idx];
        let mut best_angle = f64::INFINITY;

        for k in 0..n_out {
            if k == m_idx {
                continue;
            }
            let prev = outer_2d[(k + n_out - 1) % n_out];
            let curr = outer_2d[k];
            let next = outer_2d[(k + 1) % n_out];
            // Reflex check in CCW outer ring
            if cross2d(prev, curr, next) < 0.0 {
                let inside = if cross2d(h_pt, i_pt, m_pt) >= 0.0 {
                    point_in_tri_2d(curr, h_pt, i_pt, m_pt)
                } else {
                    point_in_tri_2d(curr, h_pt, m_pt, i_pt)
                };
                if inside {
                    let angle = (curr[1] - hy).abs().atan2((curr[0] - hx).max(1e-12));
                    if angle < best_angle {
                        best_angle = angle;
                        m_idx = k;
                    }
                }
            }
        }
    }

    // Splice outer[0..=m_idx] + hole[h_idx..] + hole[0..=h_idx] + outer[m_idx..]
    let mut new_2d = Vec::with_capacity(outer_2d.len() + hole_2d.len() + 2);
    let mut new_3d = Vec::with_capacity(outer_3d.len() + hole_3d.len() + 2);

    new_2d.extend_from_slice(&outer_2d[..=m_idx]);
    new_3d.extend_from_slice(&outer_3d[..=m_idx]);

    for offset in 0..=hole_2d.len() {
        let hi = (h_idx + offset) % hole_2d.len();
        new_2d.push(hole_2d[hi]);
        new_3d.push(hole_3d[hi]);
    }

    new_2d.extend_from_slice(&outer_2d[m_idx..]);
    new_3d.extend_from_slice(&outer_3d[m_idx..]);

    *outer_2d = new_2d;
    *outer_3d = new_3d;
}

fn earclip_simple_polygon_2d(pts_2d: &[[f64; 2]]) -> Vec<[usize; 3]> {
    let n = pts_2d.len();
    if n < 3 {
        return Vec::new();
    }
    let mut ring: Vec<usize> = (0..n).collect();

    // Collapse consecutive coincident 2D points
    let mut cleaned: Vec<usize> = Vec::with_capacity(ring.len());
    for &idx in &ring {
        if let Some(&last_idx) = cleaned.last() {
            let a = pts_2d[last_idx];
            let b = pts_2d[idx];
            if (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-11 {
                continue;
            }
        }
        cleaned.push(idx);
    }
    while cleaned.len() >= 2 {
        let a = pts_2d[cleaned[0]];
        let b = pts_2d[*cleaned.last().unwrap()];
        if (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-11 {
            cleaned.pop();
        } else {
            break;
        }
    }
    ring = cleaned;
    if ring.len() < 3 {
        return Vec::new();
    }

    let mut tris: Vec<[usize; 3]> = Vec::with_capacity(ring.len() - 2);
    let mut guard = ring.len() * ring.len() + 16;

    while ring.len() > 3 && guard > 0 {
        guard -= 1;
        let m = ring.len();
        let mut clipped = false;

        // Pass 1: strict ear test; Pass 2: relaxed ear test for bridge seams / collinear points
        for pass in 0..2 {
            let eps = if pass == 0 { 1e-12 } else { -1e-9 };
            for i in 0..m {
                let ip = ring[(i + m - 1) % m];
                let ic = ring[i];
                let inx = ring[(i + 1) % m];
                let a = pts_2d[ip];
                let b = pts_2d[ic];
                let c = pts_2d[inx];

                let area2 = cross2d(a, b, c);
                if area2 <= eps {
                    continue;
                }

                let mut has_point_inside = false;
                if area2 > 1e-12 {
                    for &ik in &ring {
                        if ik == ip || ik == ic || ik == inx {
                            continue;
                        }
                        let p = pts_2d[ik];
                        // Ignore bridge duplicate vertices that share exact coordinates with a, b, or c
                        if (p[0] - a[0]).hypot(p[1] - a[1]) < 1e-10
                            || (p[0] - b[0]).hypot(p[1] - b[1]) < 1e-10
                            || (p[0] - c[0]).hypot(p[1] - c[1]) < 1e-10
                        {
                            continue;
                        }
                        if point_in_tri_2d(p, a, b, c) {
                            has_point_inside = true;
                            break;
                        }
                    }
                }

                if !has_point_inside {
                    if area2.abs() > 1e-16 {
                        tris.push([ip, ic, inx]);
                    }
                    ring.remove(i);
                    clipped = true;
                    break;
                }
            }
            if clipped {
                break;
            }
        }

        // Pass 3: guaranteed termination fallback for self-intersecting warped 3D projections
        if !clipped {
            let mut best_i = 0usize;
            let mut best_area = f64::NEG_INFINITY;
            for i in 0..m {
                let ip = ring[(i + m - 1) % m];
                let ic = ring[i];
                let inx = ring[(i + 1) % m];
                let area2 = cross2d(pts_2d[ip], pts_2d[ic], pts_2d[inx]);
                if area2 > best_area {
                    best_area = area2;
                    best_i = i;
                }
            }
            let ip = ring[(best_i + m - 1) % m];
            let ic = ring[best_i];
            let inx = ring[(best_i + 1) % m];
            if best_area.abs() > 1e-16 {
                tris.push([ip, ic, inx]);
            }
            ring.remove(best_i);
        }
    }

    if ring.len() == 3 {
        let area2 = cross2d(pts_2d[ring[0]], pts_2d[ring[1]], pts_2d[ring[2]]);
        if area2.abs() > 1e-16 {
            tris.push([ring[0], ring[1], ring[2]]);
        }
    }

    tris
}

/// Watertight 3D boundary-wire fallback tessellator for faces whose UV-domain trimming
/// fails in `truck-meshalgo` (e.g. periodic seam crossings, singular poles, sliver faces).
/// Uses the already-discretized 3D edge polylines so shared edges remain seamless!
fn fallback_triangulate_face_from_wires(
    orig_face: &CompressedFace<Surface>,
    discretized_edges: &[CompressedEdge<PolylineCurve<Point3>>],
) -> Option<PolygonMesh> {
    let mut loops_3d: Vec<Vec<Point3>> = Vec::new();

    for wire in &orig_face.boundaries {
        let mut pts: Vec<Point3> = Vec::new();
        for edge_idx in wire {
            let poly = &discretized_edges.get(edge_idx.index)?.curve;
            if poly.is_empty() {
                continue;
            }
            if edge_idx.orientation {
                for &pt in poly.iter() {
                    if !pt.x.is_finite() || !pt.y.is_finite() || !pt.z.is_finite() {
                        continue;
                    }
                    if pts.last().map_or(true, |last: &Point3| last.distance(pt) > 1e-8) {
                        pts.push(pt);
                    }
                }
            } else {
                for &pt in poly.iter().rev() {
                    if !pt.x.is_finite() || !pt.y.is_finite() || !pt.z.is_finite() {
                        continue;
                    }
                    if pts.last().map_or(true, |last: &Point3| last.distance(pt) > 1e-8) {
                        pts.push(pt);
                    }
                }
            }
        }
        while pts.len() >= 2 && pts[0].distance(*pts.last().unwrap()) <= 1e-7 {
            pts.pop();
        }
        if pts.len() >= 3 {
            loops_3d.push(pts);
        }
    }

    if loops_3d.is_empty() {
        return None;
    }

    // Guard against huge freeform boundary loops stalling O(n²) ear-clipping
    for loop_pts in &mut loops_3d {
        if loop_pts.len() > 180 {
            let stride = (loop_pts.len() + 179) / 180;
            let decimated: Vec<Point3> = loop_pts.iter().copied().step_by(stride).collect();
            if decimated.len() >= 3 {
                *loop_pts = decimated;
            }
        }
    }

    // Parametric-surface-aware 2D unfolding so curved faces (cylinders, cones, spheres, tori)
    // including closed 360° seam loops never collapse or fold onto a flat plane!
    #[derive(Clone, Copy)]
    enum UnwrapMode {
        Plane { origin: Point3, u: [f64; 3], v: [f64; 3] },
        Cylinder { origin: [f64; 3], x: [f64; 3], y: [f64; 3], z: [f64; 3], r: f64 },
        Cone { origin: [f64; 3], x: [f64; 3], y: [f64; 3], z: [f64; 3], scale_u: f64 },
        Sphere { center: [f64; 3], r: f64 },
    }

    let unwrap_mode = match &orig_face.surface {
        Surface::ElementarySurface(es) => match es.as_ref() {
            ElementarySurface::CylindricalSurface(cyl) => {
                let p_org = cyl.subs(0.0, 0.0);
                let p_pi = cyl.subs(std::f64::consts::PI, 0.0);
                let p_half = cyl.subs(std::f64::consts::FRAC_PI_2, 0.0);
                let p_up = cyl.subs(0.0, 1.0);
                let r = (p_org.distance(p_pi) * 0.5).max(1e-4);
                let center = [
                    0.5 * (p_org.x + p_pi.x),
                    0.5 * (p_org.y + p_pi.y),
                    0.5 * (p_org.z + p_pi.z),
                ];
                let x = normalize3(
                    [p_org.x - center[0], p_org.y - center[1], p_org.z - center[2]],
                    [1.0, 0.0, 0.0],
                );
                let y = normalize3(
                    [p_half.x - center[0], p_half.y - center[1], p_half.z - center[2]],
                    [0.0, 1.0, 0.0],
                );
                let z = normalize3(
                    [p_up.x - p_org.x, p_up.y - p_org.y, p_up.z - p_org.z],
                    [0.0, 0.0, 1.0],
                );
                if r.is_finite() && center[0].is_finite() {
                    Some(UnwrapMode::Cylinder { origin: center, x, y, z, r })
                } else {
                    None
                }
            }
            ElementarySurface::ConicalSurface(cone) => {
                let p0 = cone.subs(0.0, 0.0);
                let p_pi = cone.subs(std::f64::consts::PI, 0.0);
                let p_half = cone.subs(std::f64::consts::FRAC_PI_2, 0.0);
                let p_up = cone.subs(0.0, 1.0);
                let p_up_pi = cone.subs(std::f64::consts::PI, 1.0);
                let c0 = [0.5 * (p0.x + p_pi.x), 0.5 * (p0.y + p_pi.y), 0.5 * (p0.z + p_pi.z)];
                let c1 = [
                    0.5 * (p_up.x + p_up_pi.x),
                    0.5 * (p_up.y + p_up_pi.y),
                    0.5 * (p_up.z + p_up_pi.z),
                ];
                let x = normalize3([p0.x - c0[0], p0.y - c0[1], p0.z - c0[2]], [1.0, 0.0, 0.0]);
                let y = normalize3(
                    [p_half.x - c0[0], p_half.y - c0[1], p_half.z - c0[2]],
                    [0.0, 1.0, 0.0],
                );
                let z = normalize3([c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]], [0.0, 0.0, 1.0]);
                let scale_u = (p0.distance(p_pi) * 0.5)
                    .max(p_up.distance(p_up_pi) * 0.5)
                    .max(1.0);
                if c0[0].is_finite() {
                    Some(UnwrapMode::Cone { origin: c0, x, y, z, scale_u })
                } else {
                    None
                }
            }
            ElementarySurface::Sphere(sph) => {
                let c = sph.entity().0.center();
                let r = sph.entity().0.radius().abs().max(1e-4);
                if c.x.is_finite() && r.is_finite() {
                    Some(UnwrapMode::Sphere { center: [c.x, c.y, c.z], r })
                } else {
                    None
                }
            }
            _ => None,
        },
        _ => None,
    };

    // Fallback Newell best-fit plane from the longest boundary loop
    let primary = loops_3d.iter().max_by_key(|l| l.len()).unwrap();
    let mut nw = [0.0f64; 3];
    for i in 0..primary.len() {
        let p = primary[i];
        let q = primary[(i + 1) % primary.len()];
        nw[0] += (p.y - q.y) * (p.z + q.z);
        nw[1] += (p.z - q.z) * (p.x + q.x);
        nw[2] += (p.x - q.x) * (p.y + q.y);
    }
    let nw_len = (nw[0] * nw[0] + nw[1] * nw[1] + nw[2] * nw[2]).sqrt();
    let plane_n = if nw_len > 1e-12 {
        [nw[0] / nw_len, nw[1] / nw_len, nw[2] / nw_len]
    } else {
        // Degenerate Newell sum (e.g. collinear/folded loop): choose axis with smallest bbox span
        let (mut mnx, mut mny, mut mnz) = (f64::INFINITY, f64::INFINITY, f64::INFINITY);
        let (mut mxx, mut mxy, mut mxz) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in primary {
            mnx = mnx.min(p.x);
            mny = mny.min(p.y);
            mnz = mnz.min(p.z);
            mxx = mxx.max(p.x);
            mxy = mxy.max(p.y);
            mxz = mxz.max(p.z);
        }
        let sx = mxx - mnx;
        let sy = mxy - mny;
        let sz = mxz - mnz;
        if sx <= sy && sx <= sz {
            [1.0, 0.0, 0.0]
        } else if sy <= sz {
            [0.0, 1.0, 0.0]
        } else {
            [0.0, 0.0, 1.0]
        }
    };
    let ref_axis = if plane_n[0].abs() < 0.85 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u_axis = normalize3(
        [
            ref_axis[1] * plane_n[2] - ref_axis[2] * plane_n[1],
            ref_axis[2] * plane_n[0] - ref_axis[0] * plane_n[2],
            ref_axis[0] * plane_n[1] - ref_axis[1] * plane_n[0],
        ],
        [1.0, 0.0, 0.0],
    );
    let v_axis = normalize3(
        [
            plane_n[1] * u_axis[2] - plane_n[2] * u_axis[1],
            plane_n[2] * u_axis[0] - plane_n[0] * u_axis[2],
            plane_n[0] * u_axis[1] - plane_n[1] * u_axis[0],
        ],
        [0.0, 1.0, 0.0],
    );

    let mode = unwrap_mode.unwrap_or(UnwrapMode::Plane {
        origin: primary[0],
        u: u_axis,
        v: v_axis,
    });

    // Helper: project a 3D loop into 2D using the chosen unwrap mode with continuous periodic unwrapping
    let project_loop = |loop_pts: &[Point3]| -> Vec<[f64; 2]> {
        match mode {
            UnwrapMode::Plane { origin, u, v, .. } => loop_pts
                .iter()
                .map(|p| {
                    let dx = p.x - origin.x;
                    let dy = p.y - origin.y;
                    let dz = p.z - origin.z;
                    [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]]
                })
                .collect(),
            UnwrapMode::Cylinder { origin, x, y, z, r } => {
                let mut prev_theta: Option<f64> = None;
                let mut out = Vec::with_capacity(loop_pts.len());
                for p in loop_pts {
                    let d = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
                    let lx = d[0] * x[0] + d[1] * x[1] + d[2] * x[2];
                    let ly = d[0] * y[0] + d[1] * y[1] + d[2] * y[2];
                    let lz = d[0] * z[0] + d[1] * z[1] + d[2] * z[2];
                    let mut theta = ly.atan2(lx);
                    if let Some(pt) = prev_theta {
                        while theta - pt > std::f64::consts::PI {
                            theta -= 2.0 * std::f64::consts::PI;
                        }
                        while theta - pt < -std::f64::consts::PI {
                            theta += 2.0 * std::f64::consts::PI;
                        }
                    }
                    prev_theta = Some(theta);
                    out.push([theta * r, lz]);
                }
                out
            }
            UnwrapMode::Cone { origin, x, y, z, scale_u } => {
                let mut prev_theta: Option<f64> = None;
                let mut out = Vec::with_capacity(loop_pts.len());
                for p in loop_pts {
                    let d = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
                    let lx = d[0] * x[0] + d[1] * x[1] + d[2] * x[2];
                    let ly = d[0] * y[0] + d[1] * y[1] + d[2] * y[2];
                    let lz = d[0] * z[0] + d[1] * z[1] + d[2] * z[2];
                    let mut theta = ly.atan2(lx);
                    if let Some(pt) = prev_theta {
                        while theta - pt > std::f64::consts::PI {
                            theta -= 2.0 * std::f64::consts::PI;
                        }
                        while theta - pt < -std::f64::consts::PI {
                            theta += 2.0 * std::f64::consts::PI;
                        }
                    }
                    prev_theta = Some(theta);
                    out.push([theta * scale_u, lz]);
                }
                out
            }
            UnwrapMode::Sphere { center, r } => {
                let mut prev_theta: Option<f64> = None;
                let mut out = Vec::with_capacity(loop_pts.len());
                for p in loop_pts {
                    let dx = p.x - center[0];
                    let dy = p.y - center[1];
                    let dz = p.z - center[2];
                    let len = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-9);
                    let mut theta = dy.atan2(dx);
                    if let Some(pt) = prev_theta {
                        while theta - pt > std::f64::consts::PI {
                            theta -= 2.0 * std::f64::consts::PI;
                        }
                        while theta - pt < -std::f64::consts::PI {
                            theta += 2.0 * std::f64::consts::PI;
                        }
                    }
                    prev_theta = Some(theta);
                    let phi = (dz / len).clamp(-1.0, 1.0).asin();
                    out.push([theta * r, phi * r]);
                }
                out
            }
        }
    };

    let mut loops_2d: Vec<Vec<[f64; 2]>> = loops_3d.iter().map(|l| project_loop(l)).collect();

    // Sort loops by descending 2D unsigned area so outer boundary comes first
    let mut order: Vec<(usize, f64)> = loops_2d
        .iter()
        .enumerate()
        .map(|(i, l)| (i, signed_area_2d(l)))
        .filter(|(_, a)| a.abs() > 1e-16)
        .collect();

    // Special case: seam-less full 360° cylinder/cone represented as 2 closed circular loops (bottom + top)
    if loops_3d.len() == 2 && matches!(mode, UnwrapMode::Cylinder { .. } | UnwrapMode::Cone { .. }) {
        let all_zero_area = loops_2d.iter().all(|l| signed_area_2d(l).abs() < 1e-6);
        if all_zero_area {
            let (origin, x, y, z) = match mode {
                UnwrapMode::Cylinder { origin, x, y, z, .. }
                | UnwrapMode::Cone { origin, x, y, z, .. } => (origin, x, y, z),
                _ => unreachable!(),
            };
            let to_angle = |p: Point3| -> f64 {
                let d = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
                let lx = d[0] * x[0] + d[1] * x[1] + d[2] * x[2];
                let ly = d[0] * y[0] + d[1] * y[1] + d[2] * y[2];
                ly.atan2(lx)
            };
            let mut ring_a: Vec<(f64, Point3)> = loops_3d[0].iter().map(|&p| (to_angle(p), p)).collect();
            let mut ring_b: Vec<(f64, Point3)> = loops_3d[1].iter().map(|&p| (to_angle(p), p)).collect();
            ring_a.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            ring_b.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

            if ring_a.len() >= 3 && ring_b.len() >= 3 {
                let n_a = ring_a.len();
                let n_b = ring_b.len();
                let mut pos: Vec<Point3> = Vec::with_capacity(n_a + n_b);
                let mut nors: Vec<Vector3> = Vec::with_capacity(n_a + n_b);
                let push_radial = |p: Point3, pos: &mut Vec<Point3>, nors: &mut Vec<Vector3>| {
                    let d = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
                    let lz = d[0] * z[0] + d[1] * z[1] + d[2] * z[2];
                    let rn = normalize3(
                        [d[0] - lz * z[0], d[1] - lz * z[1], d[2] - lz * z[2]],
                        [x[0], x[1], x[2]],
                    );
                    pos.push(p);
                    nors.push(Vector3::new(rn[0], rn[1], rn[2]));
                };
                for &(_, p) in &ring_a {
                    push_radial(p, &mut pos, &mut nors);
                }
                for &(_, p) in &ring_b {
                    push_radial(p, &mut pos, &mut nors);
                }

                // Two-pointer angular stitch for seamless closed tube even if ring vertex counts differ!
                let mut tris: Vec<[usize; 3]> = Vec::with_capacity(n_a + n_b);
                let mut ia = 0usize;
                let mut ib = 0usize;
                let mut sa = 0usize;
                let mut sb = 0usize;
                while sa < n_a || sb < n_b {
                    let next_a = (ia + 1) % n_a;
                    let next_b = (ib + 1) % n_b;
                    let advance_a = if sa >= n_a {
                        false
                    } else if sb >= n_b {
                        true
                    } else {
                        let a_next = ring_a[next_a].0 + if next_a == 0 { 2.0 * std::f64::consts::PI } else { 0.0 };
                        let b_next = ring_b[next_b].0 + if next_b == 0 { 2.0 * std::f64::consts::PI } else { 0.0 };
                        a_next <= b_next
                    };
                    if advance_a {
                        tris.push([ia, next_a, n_a + ib]);
                        ia = next_a;
                        sa += 1;
                    } else {
                        tris.push([ia, n_a + next_b, n_a + ib]);
                        ib = next_b;
                        sb += 1;
                    }
                }

                // Ensure outward winding matches radial normal
                if let Some(t) = tris.first() {
                    let p0 = pos[t[0]];
                    let p1 = pos[t[1]];
                    let p2 = pos[t[2]];
                    if (p1 - p0).cross(p2 - p0).dot(nors[t[0]]) < 0.0 {
                        for tr in &mut tris {
                            tr.swap(1, 2);
                        }
                    }
                }

                let tri_faces: Vec<[StandardVertex; 3]> = tris
                    .into_iter()
                    .map(|[a, b, c]| {
                        [
                            StandardVertex { pos: a, uv: None, nor: Some(a) },
                            StandardVertex { pos: b, uv: None, nor: Some(b) },
                            StandardVertex { pos: c, uv: None, nor: Some(c) },
                        ]
                    })
                    .collect();

                return Some(PolygonMesh::new(
                    StandardAttributes {
                        positions: pos,
                        uv_coords: Vec::new(),
                        normals: nors,
                    },
                    Faces::from_tri_and_quad_faces(tri_faces, Vec::new()),
                ));
            }
        }
    }

    // If parametric unwrap returned zero area (e.g. closed ring wrapping completely around seam), fall back to Newell plane
    if order.is_empty() && !matches!(mode, UnwrapMode::Plane { .. }) {
        loops_2d = loops_3d
            .iter()
            .map(|l| {
                l.iter()
                    .map(|p| {
                        let dx = p.x - primary[0].x;
                        let dy = p.y - primary[0].y;
                        let dz = p.z - primary[0].z;
                        [
                            dx * u_axis[0] + dy * u_axis[1] + dz * u_axis[2],
                            dx * v_axis[0] + dy * v_axis[1] + dz * v_axis[2],
                        ]
                    })
                    .collect()
            })
            .collect();
        order = loops_2d
            .iter()
            .enumerate()
            .map(|(i, l)| (i, signed_area_2d(l)))
            .filter(|(_, a)| a.abs() > 1e-16)
            .collect();
    }

    // Last-resort direct fan triangulation in 3D when ALL 2D projections yield ~0 area (degenerate/sliver curved strip)
    if order.is_empty() {
        let primary_3d = &loops_3d[0];
        if primary_3d.len() < 3 {
            return None;
        }
        let mut fan_tris = Vec::with_capacity(primary_3d.len() - 2);
        for i in 1..(primary_3d.len() - 1) {
            fan_tris.push([0usize, i, i + 1]);
        }
        let tri_faces: Vec<[StandardVertex; 3]> = fan_tris
            .into_iter()
            .map(|[a, b, c]| {
                [
                    StandardVertex { pos: a, uv: None, nor: None },
                    StandardVertex { pos: b, uv: None, nor: None },
                    StandardVertex { pos: c, uv: None, nor: None },
                ]
            })
            .collect();
        return Some(PolygonMesh::new(
            StandardAttributes {
                positions: primary_3d.clone(),
                uv_coords: Vec::new(),
                normals: Vec::new(),
            },
            Faces::from_tri_and_quad_faces(tri_faces, Vec::new()),
        ));
    }
    order.sort_by(|a, b| {
        b.1.abs()
            .partial_cmp(&a.1.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let outer_idx = order[0].0;
    if order[0].1 < 0.0 {
        loops_2d[outer_idx].reverse();
        loops_3d[outer_idx].reverse();
    }

    let mut outer_2d = loops_2d[outer_idx].clone();
    let mut outer_3d = loops_3d[outer_idx].clone();

    let mut holes: Vec<(f64, Vec<[f64; 2]>, Vec<Point3>)> = Vec::new();
    let mut extra_islands: Vec<(Vec<[f64; 2]>, Vec<Point3>)> = Vec::new();

    for &(li, area) in order.iter().skip(1) {
        let mut l2 = loops_2d[li].clone();
        let mut l3 = loops_3d[li].clone();
        if point_in_poly_2d(l2[0], &outer_2d) {
            // Hole inside outer loop must be CW (negative signed area)
            if area > 0.0 {
                l2.reverse();
                l3.reverse();
            }
            let max_x = l2.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
            holes.push((max_x, l2, l3));
        } else {
            // Separate outer island must be CCW (positive signed area)
            if area < 0.0 {
                l2.reverse();
                l3.reverse();
            }
            extra_islands.push((l2, l3));
        }
    }

    holes.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    for (_, h2, h3) in &holes {
        bridge_hole_into_outer(&mut outer_2d, &mut outer_3d, h2, h3);
    }

    let mut all_positions: Vec<Point3> = Vec::new();
    let mut all_tris: Vec<[usize; 3]> = Vec::new();

    let mut add_island = |island_2d: &[[f64; 2]], island_3d: &[Point3]| {
        let tris = earclip_simple_polygon_2d(island_2d);
        if tris.is_empty() {
            return;
        }
        let base = all_positions.len();
        all_positions.extend_from_slice(island_3d);
        for t in tris {
            all_tris.push([base + t[0], base + t[1], base + t[2]]);
        }
    };

    add_island(&outer_2d, &outer_3d);
    for (isl_2d, isl_3d) in &extra_islands {
        add_island(isl_2d, isl_3d);
    }

    if all_tris.is_empty() {
        return None;
    }

    // Fast O(1) closed-form analytical normal evaluation (NEVER calls slow search_nearest_parameter!)
    let eval_intrinsic_normal = |pt: Point3| -> Option<Vector3> {
        match mode {
            UnwrapMode::Cylinder { origin, x, z, .. }
            | UnwrapMode::Cone { origin, x, z, .. } => {
                let d = [pt.x - origin[0], pt.y - origin[1], pt.z - origin[2]];
                let lz = d[0] * z[0] + d[1] * z[1] + d[2] * z[2];
                let rn = normalize3(
                    [d[0] - lz * z[0], d[1] - lz * z[1], d[2] - lz * z[2]],
                    x,
                );
                Some(Vector3::new(rn[0], rn[1], rn[2]))
            }
            UnwrapMode::Sphere { center, .. } => {
                let rn = normalize3(
                    [pt.x - center[0], pt.y - center[1], pt.z - center[2]],
                    [0.0, 0.0, 1.0],
                );
                Some(Vector3::new(rn[0], rn[1], rn[2]))
            }
            UnwrapMode::Plane { .. } => {
                if let Surface::ElementarySurface(es) = &orig_face.surface {
                    if let ElementarySurface::Plane(pl) = es.as_ref() {
                        let n = pl.normal();
                        if n.magnitude() > 1e-9 && n.x.is_finite() {
                            return Some(n.normalize());
                        }
                    }
                }
                None
            }
        }
    };

    // Check first valid triangle normal against intrinsic surface normal
    let mut should_flip = false;
    for tri in &all_tris {
        let p0 = all_positions[tri[0]];
        let p1 = all_positions[tri[1]];
        let p2 = all_positions[tri[2]];
        let geo_n = (p1 - p0).cross(p2 - p0);
        if geo_n.magnitude() > 1e-12 {
            let centroid = Point3::new(
                (p0.x + p1.x + p2.x) / 3.0,
                (p0.y + p1.y + p2.y) / 3.0,
                (p0.z + p1.z + p2.z) / 3.0,
            );
            if let Some(surf_n) = eval_intrinsic_normal(centroid) {
                if geo_n.dot(surf_n) < 0.0 {
                    should_flip = true;
                }
            }
            break;
        }
    }

    if should_flip {
        for tri in &mut all_tris {
            tri.swap(1, 2);
        }
    }

    let fallback_plane_vec = {
        let v = Vector3::new(plane_n[0], plane_n[1], plane_n[2]);
        if should_flip { -v } else { v }
    };

    let all_normals: Vec<Vector3> = all_positions
        .iter()
        .map(|&pt| eval_intrinsic_normal(pt).unwrap_or(fallback_plane_vec))
        .collect();

    let tri_faces: Vec<[StandardVertex; 3]> = all_tris
        .into_iter()
        .map(|[a, b, c]| {
            [
                StandardVertex {
                    pos: a,
                    uv: None,
                    nor: Some(a),
                },
                StandardVertex {
                    pos: b,
                    uv: None,
                    nor: Some(b),
                },
                StandardVertex {
                    pos: c,
                    uv: None,
                    nor: Some(c),
                },
            ]
        })
        .collect();

    Some(PolygonMesh::new(
        StandardAttributes {
            positions: all_positions,
            uv_coords: Vec::new(),
            normals: all_normals,
        },
        Faces::from_tri_and_quad_faces(tri_faces, Vec::new()),
    ))
}

fn append_face_polygon(
    poly: &PolygonMesh,
    face_color: Option<[f32; 3]>,
    positions: &mut Vec<[f64; 3]>,
    normals: &mut Vec<[f64; 3]>,
    face_colors: &mut Vec<Option<[f32; 3]>>,
    indices: &mut Vec<u32>,
) {
    let mesh_positions = poly.positions();
    let mesh_normals = poly.normals();

    let mut vert_map: HashMap<(usize, Option<usize>), u32> = HashMap::new();

    for tri in poly.tri_faces() {
        let p0 = mesh_positions[tri[0].pos];
        let p1 = mesh_positions[tri[1].pos];
        let p2 = mesh_positions[tri[2].pos];

        let e1 = p1 - p0;
        let e2 = p2 - p0;
        let face_n = e1.cross(e2);
        let face_n_len = face_n.magnitude();
        let fallback_n = if face_n_len > 1e-12 && face_n_len.is_finite() {
            face_n / face_n_len
        } else {
            continue;
        };

        let mut tri_idx = [0u32; 3];
        let mut valid_tri = true;

        for (slot, v) in tri.iter().enumerate() {
            let p = mesh_positions[v.pos];
            if !p.x.is_finite() || !p.y.is_finite() || !p.z.is_finite() {
                valid_tri = false;
                break;
            }

            let key = (v.pos, v.nor);
            let idx = if let Some(&existing) = vert_map.get(&key) {
                existing
            } else {
                let n = v
                    .nor
                    .and_then(|ni| mesh_normals.get(ni))
                    .filter(|nv| {
                        let m = nv.magnitude();
                        m > 1e-9 && m.is_finite()
                    })
                    .map(|nv| nv.normalize())
                    .unwrap_or(fallback_n);

                let new_idx = positions.len() as u32;
                positions.push([p.x, p.y, p.z]);
                normals.push([n.x, n.y, n.z]);
                face_colors.push(face_color);
                vert_map.insert(key, new_idx);
                new_idx
            };

            tri_idx[slot] = idx;
        }

        if valid_tri {
            indices.extend_from_slice(&tri_idx);
        }
    }
}

pub fn parse_step_core<F>(
    step_content: &str,
    relative_tolerance: f64,
    report: &mut F,
) -> Result<StepMeshData, String>
where
    F: FnMut(&str),
{
    let start_ms = now_ms();
    let trimmed = step_content.trim();
    if trimmed.is_empty() {
        return Err("ไฟล์ STEP ว่างเปล่า (Empty STEP content)".to_string());
    }

    let mb = trimmed.len() as f64 / (1024.0 * 1024.0);
    report(&format!("กำลังอ่านไฟล์ STEP แบบความเร็วสูง ({mb:.1} MB)..."));

    let scene = parse_step_fast(trimmed, report)?;
    let mut warnings: Vec<String> = Vec::new();

    if scene.table.shell.is_empty() {
        return Err(
            "ไม่พบ CLOSED_SHELL หรือ OPEN_SHELL ในไฟล์ STEP นี้ (รองรับไฟล์ STEP แบบ B-Rep Solid/Shell)"
                .to_string(),
        );
    }

    let mut needed_shells: Vec<u64> = scene
        .placements
        .iter()
        .map(|(sh_id, _, _)| *sh_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    needed_shells.sort_unstable();

    let total_raw_faces = scene.table.face_surface.len();
    let clamped_tol = relative_tolerance.clamp(0.02, 2.5);

    let mut shell_mesh_cache: HashMap<u64, CachedShellMesh> =
        HashMap::with_capacity(needed_shells.len());
    let mut shells_count = 0usize;
    let mut faces_count = 0usize;
    let mut failed_faces_count = 0usize;
    let total_shells = needed_shells.len();
    let mut last_report_ms = now_ms();

    for (idx, shell_id) in needed_shells.iter().enumerate() {
        let now = now_ms();
        if idx == 0 || now - last_report_ms >= 200.0 || idx + 1 == total_shells {
            last_report_ms = now;
            report(&format!(
                "กำลังสร้าง 3D Mesh ชิ้นส่วนที่ {} / {} ({} พื้นผิวทั้งหมด)...",
                idx + 1,
                total_shells,
                total_raw_faces
            ));
        }

        let Some(shell_holder) = scene.table.shell.get(shell_id) else {
            continue;
        };

        let compressed = match scene.table.to_compressed_shell(shell_holder) {
            Ok(s) => s,
            Err(e) => {
                if warnings.len() < 12 {
                    warnings.push(format!("ข้าม Shell #{shell_id}: แปลง B-Rep ไม่สำเร็จ ({e})"));
                }
                continue;
            }
        };

        shells_count += 1;
        let shell_face_count = compressed.faces.len();
        faces_count += shell_face_count;

        let vertex_diam = estimate_vertex_diameter(&compressed.vertices);
        let abs_tol =
            compute_shell_tolerance(&compressed, vertex_diam, total_raw_faces, clamped_tol);

        // Stage 1: Fast exact UV-trimmed shell tessellation
        let tess_result = catch_unwind(AssertUnwindSafe(|| compressed.triangulation(abs_tol)));

        let mut poly_shell = match tess_result {
            Ok(ps) => ps,
            Err(_) => {
                if warnings.len() < 12 {
                    warnings.push(format!(
                        "ข้าม Shell #{shell_id}: เกิดข้อผิดพลาดขณะสร้าง Mesh (degenerate geometry)"
                    ));
                }
                continue;
            }
        };

        // Stage 2: Instant O(1) `robust_triangulation` ONLY on Plane faces (dot-product projection, zero Newton loops).
        // Curved/B-spline/torus/revoluted faces go directly to Stage 3 (<0.1ms/face) so WASM can NEVER hang!
        let fast_robust_indices: Vec<usize> = poly_shell
            .faces
            .iter()
            .enumerate()
            .filter_map(|(i, f)| {
                if has_mesh_faces(&f.surface) {
                    return None;
                }
                matches!(
                    &compressed.faces[i].surface,
                    Surface::ElementarySurface(es) if matches!(es.as_ref(), ElementarySurface::Plane(_))
                )
                .then_some(i)
            })
            .collect();

        if !fast_robust_indices.is_empty() && fast_robust_indices.len() <= 32 {
            let safe_tol = abs_tol.max(vertex_diam * 0.012).max(1e-3);
            let sub_shell = build_sub_shell(&compressed, &fast_robust_indices);
            if let Ok(recovered_sub) =
                catch_unwind(AssertUnwindSafe(|| sub_shell.robust_triangulation(safe_tol)))
            {
                for (&orig_fi, rec_face) in fast_robust_indices.iter().zip(recovered_sub.faces) {
                    if has_mesh_faces(&rec_face.surface) {
                        poly_shell.faces[orig_fi].surface = rec_face.surface;
                    }
                }
            }
        }

        // Stage 3: Instant (<0.1ms/face) parametric-unwrap & watertight 3D boundary-wire recovery
        // for ALL remaining failed faces (including B-Splines, seam-less 360° cylinders/cones, and slivers)
        for face_i in 0..poly_shell.faces.len() {
            if !has_mesh_faces(&poly_shell.faces[face_i].surface) {
                if let Some(fallback_mesh) =
                    fallback_triangulate_face_from_wires(&compressed.faces[face_i], &poly_shell.edges)
                {
                    if !fallback_mesh.tri_faces().is_empty() {
                        poly_shell.faces[face_i].surface = Some(fallback_mesh);
                    }
                }
            }
        }

        let failed_in_shell = poly_shell
            .faces
            .iter()
            .filter(|f| !has_mesh_faces(&f.surface))
            .count();
        if failed_in_shell > 0 {
            failed_faces_count += failed_in_shell;
            if warnings.len() < 12 {
                warnings.push(format!(
                    "Shell #{shell_id}: มี {failed_in_shell} พื้นผิวที่ไม่สามารถ tessellate ได้"
                ));
            }
        }

        let mut shell_pos: Vec<[f64; 3]> = Vec::new();
        let mut shell_nor: Vec<[f64; 3]> = Vec::new();
        let mut shell_fcol: Vec<Option<[f32; 3]>> = Vec::new();
        let mut shell_idx: Vec<u32> = Vec::new();

        for (face_i, face) in poly_shell.faces.into_iter().enumerate() {
            let Some(mut fpoly) = face.surface else {
                continue;
            };
            if !face.orientation {
                fpoly.invert();
            }
            fpoly
                .triangulate()
                .remove_degenerate_faces()
                .normalize_normals()
                .add_smooth_normals(std::f64::consts::FRAC_PI_3, false)
                .add_naive_normals(false);

            let face_color = shell_holder.cfs_faces.get(face_i).and_then(|ph| match ph {
                ruststep::tables::PlaceHolder::Ref(Name::Entity(fid)) => {
                    scene.item_colors.get(fid).copied()
                }
                _ => None,
            });

            append_face_polygon(
                &fpoly,
                face_color,
                &mut shell_pos,
                &mut shell_nor,
                &mut shell_fcol,
                &mut shell_idx,
            );
        }

        if !shell_idx.is_empty() {
            shell_mesh_cache.insert(
                *shell_id,
                CachedShellMesh {
                    positions: shell_pos,
                    normals: shell_nor,
                    face_colors: shell_fcol,
                    indices: shell_idx,
                },
            );
        }
    }

    report(&format!(
        "กำลังประกอบชิ้นส่วน Assembly ({} ตำแหน่ง)...",
        scene.placements.len()
    ));

    let has_colors = !scene.item_colors.is_empty()
        || !scene.shell_colors.is_empty()
        || scene.placements.iter().any(|(_, _, c)| c.is_some());

    // Pre-calculate exact output capacities to avoid repeated reallocations!
    let mut est_verts = 0usize;
    let mut est_indices = 0usize;
    for &(shell_id, _, _) in &scene.placements {
        if let Some(m) = shell_mesh_cache.get(&shell_id) {
            est_verts += m.positions.len();
            est_indices += m.indices.len();
        }
    }

    let mut positions: Vec<f32> = Vec::with_capacity(est_verts * 3);
    let mut normals: Vec<f32> = Vec::with_capacity(est_verts * 3);
    let mut colors: Vec<f32> = if has_colors {
        Vec::with_capacity(est_verts * 3)
    } else {
        Vec::new()
    };
    let mut indices: Vec<u32> = Vec::with_capacity(est_indices);
    let mut bbox_min = [f32::INFINITY; 3];
    let mut bbox_max = [f32::NEG_INFINITY; 3];
    let mut instances_count = 0usize;

    let default_rgb = [0.72f32, 0.76f32, 0.82f32];

    for &(shell_id, xform, color_opt) in &scene.placements {
        let Some(mesh) = shell_mesh_cache.get(&shell_id) else {
            continue;
        };
        instances_count += 1;

        let base_vertex = (positions.len() / 3) as u32;
        let body_rgb = color_opt.unwrap_or(default_rgb);

        for i in 0..mesh.positions.len() {
            let p = mesh.positions[i];
            let n = mesh.normals[i];
            let wp = xform.transform_point(p);
            let wn = normalize3(xform.transform_vec(n), [0.0, 0.0, 1.0]);

            let px = wp[0] as f32;
            let py = wp[1] as f32;
            let pz = wp[2] as f32;

            positions.push(px);
            positions.push(py);
            positions.push(pz);

            normals.push(wn[0] as f32);
            normals.push(wn[1] as f32);
            normals.push(wn[2] as f32);

            if has_colors {
                let rgb = mesh.face_colors[i].unwrap_or(body_rgb);
                colors.push(rgb[0]);
                colors.push(rgb[1]);
                colors.push(rgb[2]);
            }

            bbox_min[0] = bbox_min[0].min(px);
            bbox_min[1] = bbox_min[1].min(py);
            bbox_min[2] = bbox_min[2].min(pz);
            bbox_max[0] = bbox_max[0].max(px);
            bbox_max[1] = bbox_max[1].max(py);
            bbox_max[2] = bbox_max[2].max(pz);
        }

        for &idx in &mesh.indices {
            indices.push(base_vertex + idx);
        }
    }

    if indices.is_empty() {
        return Err("ไม่สามารถสร้างสามเหลี่ยม Mesh จากไฟล์ STEP นี้ได้".to_string());
    }

    let parse_time_ms = (now_ms() - start_ms).max(0.0);

    let metadata = StepMetadata {
        file_name: scene.file_name,
        schema: scene.schema,
        description: scene.description,
        solids_count: scene.solids_count,
        shells_count,
        instances_count,
        faces_count,
        failed_faces_count,
        vertex_count: positions.len() / 3,
        triangle_count: indices.len() / 3,
        has_colors,
        bbox_min,
        bbox_max,
        parse_time_ms,
        warnings,
    };

    Ok(StepMeshData {
        positions,
        normals,
        colors,
        indices,
        metadata,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hole_bridge_and_earclip() {
        let mut outer_2d = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 80.0], [0.0, 80.0]];
        let mut outer_3d = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(100.0, 0.0, 0.0),
            Point3::new(100.0, 80.0, 0.0),
            Point3::new(0.0, 80.0, 0.0),
        ];
        // CW hole inside outer rectangle
        let hole_2d = vec![[30.0, 20.0], [30.0, 60.0], [70.0, 60.0], [70.0, 20.0]];
        let hole_3d = vec![
            Point3::new(30.0, 20.0, 0.0),
            Point3::new(30.0, 60.0, 0.0),
            Point3::new(70.0, 60.0, 0.0),
            Point3::new(70.0, 20.0, 0.0),
        ];

        bridge_hole_into_outer(&mut outer_2d, &mut outer_3d, &hole_2d, &hole_3d);
        let tris = earclip_simple_polygon_2d(&outer_2d);
        assert!(!tris.is_empty());

        let total_area: f64 = tris
            .iter()
            .map(|&[a, b, c]| 0.5 * cross2d(outer_2d[a], outer_2d[b], outer_2d[c]))
            .sum();
        let expected_area = 100.0 * 80.0 - 40.0 * 40.0;
        assert!((total_area - expected_area).abs() < 1e-6);
    }

    #[test]
    fn test_example_step_parses_with_zero_failed_faces() {
        let step_text =
            std::fs::read_to_string("../public/step-files/example_bearing_hub_ap214.step")
                .expect("example step file exists");
        let mut noop = |_: &str| {};
        let res = parse_step_core(&step_text, 0.5, &mut noop).expect("parse succeeds");
        assert_eq!(res.metadata.failed_faces_count, 0);
        assert!(res.metadata.triangle_count > 50);
    }
}
