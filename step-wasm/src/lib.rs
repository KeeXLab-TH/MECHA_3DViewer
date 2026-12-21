mod fast_parser;

use fast_parser::{normalize3, parse_step_fast};
use ruststep::ast::Name;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use truck_meshalgo::prelude::*;
use truck_stepio::r#in::alias::{Conic3D, Curve3D, ElementarySurface, Surface};
use truck_topology::compress::CompressedShell;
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

        let tess_result = catch_unwind(AssertUnwindSafe(|| {
            let fast = compressed.triangulation(abs_tol);
            let any_ok = fast.faces.iter().any(|f| f.surface.is_some());
            if any_ok || shell_face_count > 20 {
                fast
            } else {
                let safe_robust_tol = abs_tol.max(vertex_diam * 0.015).max(1e-3);
                compressed.robust_triangulation(safe_robust_tol)
            }
        }));

        let poly_shell = match tess_result {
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

        let failed_in_shell = poly_shell
            .faces
            .iter()
            .filter(|f| f.surface.is_none())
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
