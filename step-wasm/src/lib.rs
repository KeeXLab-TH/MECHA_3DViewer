use ruststep::ast::{DataSection, EntityInstance, Name, Parameter, Record};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use truck_meshalgo::prelude::*;
use truck_stepio::r#in::alias::{Conic3D, Curve3D, ElementarySurface, Surface};
use truck_stepio::r#in::Table;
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

    let data = parse_step_core(step_content, tolerance, &mut report)
        .map_err(|msg| JsError::new(&msg))?;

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

fn extract_first_string(param: &Parameter) -> String {
    match param {
        Parameter::String(s) => s.clone(),
        Parameter::List(items) => items
            .iter()
            .filter_map(|p| match p {
                Parameter::String(s) if !s.is_empty() => Some(s.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join(", "),
        _ => String::new(),
    }
}

fn as_ref_id(param: &Parameter) -> Option<u64> {
    match param {
        Parameter::Ref(Name::Entity(id)) => Some(*id),
        _ => None,
    }
}

fn as_ref_list(param: &Parameter) -> Vec<u64> {
    match param {
        Parameter::List(items) => items.iter().filter_map(as_ref_id).collect(),
        _ => Vec::new(),
    }
}

fn as_f64(param: &Parameter) -> Option<f64> {
    match param {
        Parameter::Real(v) => Some(*v),
        Parameter::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

fn parse_header_metadata(header: &[Record]) -> (String, String, String) {
    let mut file_name = String::new();
    let mut schema = String::new();
    let mut description = String::new();

    for rec in header {
        match rec.name.as_str() {
            "FILE_NAME" => {
                if let Parameter::List(params) = &rec.parameter {
                    if let Some(first) = params.first() {
                        file_name = extract_first_string(first);
                    }
                }
            }
            "FILE_SCHEMA" => {
                if let Parameter::List(params) = &rec.parameter {
                    if let Some(first) = params.first() {
                        schema = extract_first_string(first);
                    }
                }
            }
            "FILE_DESCRIPTION" => {
                if let Parameter::List(params) = &rec.parameter {
                    if let Some(first) = params.first() {
                        description = extract_first_string(first);
                    }
                }
            }
            _ => {}
        }
    }

    (file_name, schema, description)
}

/// Rigid 3D transform (orthonormal 3x3 rotation + translation)
#[derive(Debug, Clone, Copy)]
struct RigidTransform {
    /// Columns: x_axis, y_axis, z_axis
    rot: [[f64; 3]; 3],
    trans: [f64; 3],
}

impl RigidTransform {
    fn identity() -> Self {
        Self {
            rot: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            trans: [0.0, 0.0, 0.0],
        }
    }

    fn from_axis2(origin: [f64; 3], z_dir: Option<[f64; 3]>, x_ref: Option<[f64; 3]>) -> Self {
        let z = normalize3(z_dir.unwrap_or([0.0, 0.0, 1.0]), [0.0, 0.0, 1.0]);
        let raw_x = x_ref.unwrap_or_else(|| {
            if z[0].abs() < 0.9 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            }
        });
        let dot_xz = dot3(raw_x, z);
        let proj_x = [
            raw_x[0] - dot_xz * z[0],
            raw_x[1] - dot_xz * z[1],
            raw_x[2] - dot_xz * z[2],
        ];
        let fallback_x = if z[0].abs() < 0.9 {
            normalize3(cross3([1.0, 0.0, 0.0], z), [1.0, 0.0, 0.0])
        } else {
            normalize3(cross3([0.0, 1.0, 0.0], z), [0.0, 1.0, 0.0])
        };
        let x = normalize3(proj_x, fallback_x);
        let y = normalize3(cross3(z, x), [0.0, 1.0, 0.0]);

        Self {
            rot: [x, y, z],
            trans: origin,
        }
    }

    fn inverse(&self) -> Self {
        // Transpose of column-major 3x3 rotation
        let r = self.rot;
        let inv_rot = [
            [r[0][0], r[1][0], r[2][0]],
            [r[0][1], r[1][1], r[2][1]],
            [r[0][2], r[1][2], r[2][2]],
        ];
        let t = self.trans;
        let inv_trans = [
            -(r[0][0] * t[0] + r[0][1] * t[1] + r[0][2] * t[2]),
            -(r[1][0] * t[0] + r[1][1] * t[1] + r[1][2] * t[2]),
            -(r[2][0] * t[0] + r[2][1] * t[1] + r[2][2] * t[2]),
        ];
        Self {
            rot: inv_rot,
            trans: inv_trans,
        }
    }

    /// Compose `self * rhs`
    fn mul(&self, rhs: &Self) -> Self {
        let mut out_rot = [[0.0; 3]; 3];
        for col in 0..3 {
            out_rot[col] = self.transform_vec(rhs.rot[col]);
        }
        let out_trans = self.transform_point(rhs.trans);
        Self {
            rot: out_rot,
            trans: out_trans,
        }
    }

    #[inline]
    fn transform_point(&self, p: [f64; 3]) -> [f64; 3] {
        let r = self.rot;
        [
            r[0][0] * p[0] + r[1][0] * p[1] + r[2][0] * p[2] + self.trans[0],
            r[0][1] * p[0] + r[1][1] * p[1] + r[2][1] * p[2] + self.trans[1],
            r[0][2] * p[0] + r[1][2] * p[1] + r[2][2] * p[2] + self.trans[2],
        ]
    }

    #[inline]
    fn transform_vec(&self, v: [f64; 3]) -> [f64; 3] {
        let r = self.rot;
        [
            r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2],
            r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2],
            r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2],
        ]
    }
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn normalize3(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-12 && len.is_finite() {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        fallback
    }
}

struct AssemblyGraph {
    solids_count: usize,
    /// Maps any styled entity ID (face, shell, solid) -> RGB color
    item_colors: HashMap<u64, [f32; 3]>,
    /// Maps shell_id -> optional RGB color
    shell_colors: HashMap<u64, [f32; 3]>,
    /// Resolved list of (shell_id, world_transform, optional_rgb)
    placements: Vec<(u64, RigidTransform, Option<[f32; 3]>)>,
}

fn extract_assembly_and_colors(data_section: &DataSection, table: &Table) -> AssemblyGraph {
    let mut points: HashMap<u64, [f64; 3]> = HashMap::new();
    let mut dirs: HashMap<u64, [f64; 3]> = HashMap::new();
    let mut axis2s: HashMap<u64, (u64, Option<u64>, Option<u64>)> = HashMap::new();

    // Solid / surface model -> shell IDs
    let mut solid_to_shells: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut solids_count = 0usize;

    // Shape representations
    let mut rep_items: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut rep_links: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut idt_map: HashMap<u64, (u64, u64)> = HashMap::new();
    let mut raw_rel_transforms: Vec<(u64, u64, u64)> = Vec::new(); // (rep1, rep2, idt_id)

    // Colors / styles
    let mut colour_rgb: HashMap<u64, [f32; 3]> = HashMap::new();
    let mut fill_area_colour: HashMap<u64, u64> = HashMap::new();
    let mut fill_area_style: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut surface_style_fill: HashMap<u64, u64> = HashMap::new();
    let mut surface_side_style: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut surface_style_usage: HashMap<u64, u64> = HashMap::new();
    let mut pres_style_assign: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut styled_items: Vec<(Vec<u64>, u64)> = Vec::new(); // (style_ids, target_item_id)

    for entity in &data_section.entities {
        match entity {
            EntityInstance::Simple { id, record } => {
                let params = match &record.parameter {
                    Parameter::List(p) => p.as_slice(),
                    _ => &[],
                };
                match record.name.as_str() {
                    "CARTESIAN_POINT" => {
                        if let Some(Parameter::List(coords)) = params.get(1) {
                            if coords.len() >= 3 {
                                if let (Some(x), Some(y), Some(z)) =
                                    (as_f64(&coords[0]), as_f64(&coords[1]), as_f64(&coords[2]))
                                {
                                    points.insert(*id, [x, y, z]);
                                }
                            }
                        }
                    }
                    "DIRECTION" => {
                        if let Some(Parameter::List(coords)) = params.get(1) {
                            if coords.len() >= 3 {
                                if let (Some(x), Some(y), Some(z)) =
                                    (as_f64(&coords[0]), as_f64(&coords[1]), as_f64(&coords[2]))
                                {
                                    dirs.insert(*id, [x, y, z]);
                                }
                            }
                        }
                    }
                    "AXIS2_PLACEMENT_3D" => {
                        if let Some(loc_id) = params.get(1).and_then(as_ref_id) {
                            let axis_id = params.get(2).and_then(as_ref_id);
                            let ref_id = params.get(3).and_then(as_ref_id);
                            axis2s.insert(*id, (loc_id, axis_id, ref_id));
                        }
                    }
                    "MANIFOLD_SOLID_BREP" | "FACETED_BREP" => {
                        solids_count += 1;
                        if let Some(shell_id) = params.get(1).and_then(as_ref_id) {
                            solid_to_shells.insert(*id, vec![shell_id]);
                        }
                    }
                    "BREP_WITH_VOIDS" => {
                        solids_count += 1;
                        let mut shells = Vec::new();
                        if let Some(outer) = params.get(1).and_then(as_ref_id) {
                            shells.push(outer);
                        }
                        if let Some(voids) = params.get(2) {
                            shells.extend(as_ref_list(voids));
                        }
                        if !shells.is_empty() {
                            solid_to_shells.insert(*id, shells);
                        }
                    }
                    "SHELL_BASED_SURFACE_MODEL" => {
                        if let Some(shells_param) = params.get(1) {
                            let shells = as_ref_list(shells_param);
                            if !shells.is_empty() {
                                solid_to_shells.insert(*id, shells);
                            }
                        }
                    }
                    "SHAPE_REPRESENTATION"
                    | "ADVANCED_BREP_SHAPE_REPRESENTATION"
                    | "MANIFOLD_SURFACE_SHAPE_REPRESENTATION"
                    | "FACETED_BREP_SHAPE_REPRESENTATION" => {
                        if let Some(items_param) = params.get(1) {
                            rep_items.insert(*id, as_ref_list(items_param));
                        }
                    }
                    "SHAPE_REPRESENTATION_RELATIONSHIP" => {
                        if let (Some(r1), Some(r2)) = (
                            params.get(2).and_then(as_ref_id),
                            params.get(3).and_then(as_ref_id),
                        ) {
                            rep_links.entry(r1).or_default().push(r2);
                            rep_links.entry(r2).or_default().push(r1);
                        }
                    }
                    "ITEM_DEFINED_TRANSFORMATION" => {
                        if let (Some(a1), Some(a2)) = (
                            params.get(2).and_then(as_ref_id),
                            params.get(3).and_then(as_ref_id),
                        ) {
                            idt_map.insert(*id, (a1, a2));
                        }
                    }
                    "COLOUR_RGB" => {
                        if let (Some(r), Some(g), Some(b)) = (
                            params.get(1).and_then(as_f64),
                            params.get(2).and_then(as_f64),
                            params.get(3).and_then(as_f64),
                        ) {
                            colour_rgb.insert(
                                *id,
                                [
                                    r.clamp(0.0, 1.0) as f32,
                                    g.clamp(0.0, 1.0) as f32,
                                    b.clamp(0.0, 1.0) as f32,
                                ],
                            );
                        }
                    }
                    "DRAUGHTING_PRE_DEFINED_COLOUR" => {
                        if let Some(p0) = params.first() {
                            let name = extract_first_string(p0).to_lowercase();
                            let rgb = match name.as_str() {
                                "red" => Some([0.9, 0.15, 0.15]),
                                "green" => Some([0.15, 0.78, 0.25]),
                                "blue" => Some([0.18, 0.45, 0.92]),
                                "yellow" => Some([0.95, 0.85, 0.15]),
                                "magenta" => Some([0.85, 0.2, 0.85]),
                                "cyan" => Some([0.15, 0.82, 0.88]),
                                "white" => Some([0.95, 0.95, 0.95]),
                                "black" => Some([0.12, 0.12, 0.14]),
                                _ => None,
                            };
                            if let Some(c) = rgb {
                                colour_rgb.insert(*id, c);
                            }
                        }
                    }
                    "FILL_AREA_STYLE_COLOUR" => {
                        if let Some(c_id) = params.get(1).and_then(as_ref_id) {
                            fill_area_colour.insert(*id, c_id);
                        }
                    }
                    "FILL_AREA_STYLE" => {
                        if let Some(list) = params.get(1) {
                            fill_area_style.insert(*id, as_ref_list(list));
                        }
                    }
                    "SURFACE_STYLE_FILL_AREA" => {
                        if let Some(fas_id) = params.get(0).and_then(as_ref_id) {
                            surface_style_fill.insert(*id, fas_id);
                        }
                    }
                    "SURFACE_SIDE_STYLE" => {
                        if let Some(list) = params.get(1) {
                            surface_side_style.insert(*id, as_ref_list(list));
                        }
                    }
                    "SURFACE_STYLE_USAGE" => {
                        if let Some(sss_id) = params.get(1).and_then(as_ref_id) {
                            surface_style_usage.insert(*id, sss_id);
                        }
                    }
                    "PRESENTATION_STYLE_ASSIGNMENT" => {
                        if let Some(list) = params.get(0) {
                            pres_style_assign.insert(*id, as_ref_list(list));
                        }
                    }
                    "STYLED_ITEM" | "OVER_RIDING_STYLED_ITEM" => {
                        if let (Some(styles_p), Some(target_id)) =
                            (params.get(1), params.get(2).and_then(as_ref_id))
                        {
                            styled_items.push((as_ref_list(styles_p), target_id));
                        }
                    }
                    _ => {}
                }
            }
            EntityInstance::Complex { subsuper, .. } => {
                let mut rel_pair: Option<(u64, u64)> = None;
                let mut trans_id: Option<u64> = None;
                for rec in &subsuper.0 {
                    let params = match &rec.parameter {
                        Parameter::List(p) => p.as_slice(),
                        _ => &[],
                    };
                    match rec.name.as_str() {
                        "REPRESENTATION_RELATIONSHIP" => {
                            if let (Some(r1), Some(r2)) = (
                                params.get(2).and_then(as_ref_id),
                                params.get(3).and_then(as_ref_id),
                            ) {
                                rel_pair = Some((r1, r2));
                            }
                        }
                        "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION" => {
                            trans_id = params.first().and_then(as_ref_id);
                        }
                        _ => {}
                    }
                }
                if let (Some((r1, r2)), Some(idt)) = (rel_pair, trans_id) {
                    raw_rel_transforms.push((r1, r2, idt));
                }
            }
        }
    }

    // Resolve colors: STYLED_ITEM -> solid/shell RGB
    let resolve_style_rgb = |style_id: u64| -> Option<[f32; 3]> {
        let mut stack = vec![style_id];
        let mut visited = HashSet::new();
        while let Some(cur) = stack.pop() {
            if !visited.insert(cur) {
                continue;
            }
            if let Some(&rgb) = colour_rgb.get(&cur) {
                return Some(rgb);
            }
            if let Some(&next) = fill_area_colour.get(&cur) {
                stack.push(next);
            }
            if let Some(list) = fill_area_style.get(&cur) {
                stack.extend(list.iter().copied());
            }
            if let Some(&next) = surface_style_fill.get(&cur) {
                stack.push(next);
            }
            if let Some(list) = surface_side_style.get(&cur) {
                stack.extend(list.iter().copied());
            }
            if let Some(&next) = surface_style_usage.get(&cur) {
                stack.push(next);
            }
            if let Some(list) = pres_style_assign.get(&cur) {
                stack.extend(list.iter().copied());
            }
        }
        None
    };

    let mut item_colors: HashMap<u64, [f32; 3]> = HashMap::new();
    let mut shell_colors: HashMap<u64, [f32; 3]> = HashMap::new();
    for (styles, target_id) in &styled_items {
        if let Some(rgb) = styles.iter().find_map(|&s| resolve_style_rgb(s)) {
            item_colors.insert(*target_id, rgb);
            if table.shell.contains_key(target_id) {
                shell_colors.insert(*target_id, rgb);
            } else if let Some(shells) = solid_to_shells.get(target_id) {
                for &sh in shells {
                    shell_colors.entry(sh).or_insert(rgb);
                }
            }
        }
    }

    let build_axis2 = |axis_id: u64| -> RigidTransform {
        if let Some(&(loc_id, z_id, x_id)) = axis2s.get(&axis_id) {
            let origin = points.get(&loc_id).copied().unwrap_or([0.0, 0.0, 0.0]);
            let z_dir = z_id.and_then(|id| dirs.get(&id).copied());
            let x_dir = x_id.and_then(|id| dirs.get(&id).copied());
            RigidTransform::from_axis2(origin, z_dir, x_dir)
        } else {
            RigidTransform::identity()
        }
    };

    // Build directed parent -> [(child_rep, transform)] graph
    let mut children_map: HashMap<u64, Vec<(u64, RigidTransform)>> = HashMap::new();
    let mut has_parent: HashSet<u64> = HashSet::new();

    for &(r1, r2, idt_id) in &raw_rel_transforms {
        let Some(&(a1, a2)) = idt_map.get(&idt_id) else {
            continue;
        };

        // Determine parent vs child and which axis belongs to which rep
        let r1_items = rep_items.get(&r1);
        let r2_items = rep_items.get(&r2);
        let a1_in_r1 = r1_items.map_or(false, |v| v.contains(&a1));
        let a2_in_r2 = r2_items.map_or(false, |v| v.contains(&a2));
        let a1_in_r2 = r2_items.map_or(false, |v| v.contains(&a1));
        let a2_in_r1 = r1_items.map_or(false, |v| v.contains(&a2));

        // Standard SolidWorks/AP214: r1 = parent, r2 = child, a1 in r1 (parent placement), a2 in r2 (child origin)
        // Some CAD exporters swap (r1, r2) or (a1, a2): handle cleanly!
        let (parent_rep, child_rep, parent_axis, child_axis) = if a1_in_r1 && a2_in_r2 {
            (r1, r2, a1, a2)
        } else if a1_in_r2 && a2_in_r1 {
            // Check which one has more items or is linked to a BREP
            let r1_is_brep = rep_links.contains_key(&r1)
                || r1_items.map_or(false, |v| {
                    v.iter()
                        .any(|i| solid_to_shells.contains_key(i) || table.shell.contains_key(i))
                });
            if r1_is_brep {
                (r2, r1, a1, a2)
            } else {
                (r1, r2, a2, a1)
            }
        } else {
            (r1, r2, a1, a2)
        };

        let m_parent = build_axis2(parent_axis);
        let m_child = build_axis2(child_axis);
        let local_xform = m_parent.mul(&m_child.inverse());

        children_map
            .entry(parent_rep)
            .or_default()
            .push((child_rep, local_xform));
        has_parent.insert(child_rep);
    }

    // Collect shells directly owned by a representation (including linked ADVANCED_BREP_SHAPE_REPRESENTATION)
    let collect_rep_shells = |start_rep: u64| -> Vec<(u64, Option<[f32; 3]>)> {
        let mut out = Vec::new();
        let mut visited_reps = HashSet::new();
        let mut queue = vec![start_rep];
        while let Some(rep) = queue.pop() {
            if !visited_reps.insert(rep) {
                continue;
            }
            let rep_color = item_colors.get(&rep).copied();
            if let Some(items) = rep_items.get(&rep) {
                for &item in items {
                    let color = item_colors.get(&item).copied().or(rep_color);
                    if table.shell.contains_key(&item) {
                        out.push((item, color.or_else(|| shell_colors.get(&item).copied())));
                    } else if let Some(shells) = solid_to_shells.get(&item) {
                        for &sh in shells {
                            if table.shell.contains_key(&sh) {
                                out.push((sh, color.or_else(|| shell_colors.get(&sh).copied())));
                            }
                        }
                    }
                }
            }
            if let Some(linked) = rep_links.get(&rep) {
                for &l in linked {
                    if !visited_reps.contains(&l) {
                        queue.push(l);
                    }
                }
            }
        }
        out
    };

    let mut placements: Vec<(u64, RigidTransform, Option<[f32; 3]>)> = Vec::new();

    if !children_map.is_empty() {
        // Find root assembly representations (parents that have no parent themselves)
        let mut roots: Vec<u64> = children_map
            .keys()
            .copied()
            .filter(|id| !has_parent.contains(id))
            .collect();
        roots.sort_unstable();

        // Traverse assembly tree iteratively with depth limit
        let mut stack: Vec<(u64, RigidTransform, usize)> = roots
            .into_iter()
            .map(|r| (r, RigidTransform::identity(), 0))
            .collect();

        while let Some((rep_id, world_xform, depth)) = stack.pop() {
            if depth > 32 {
                continue;
            }
            let own_shells = collect_rep_shells(rep_id);
            for (sh_id, color) in own_shells {
                placements.push((sh_id, world_xform, color));
            }
            if let Some(children) = children_map.get(&rep_id) {
                for &(child_id, child_xform) in children {
                    stack.push((child_id, world_xform.mul(&child_xform), depth + 1));
                }
            }
        }
    }

    // Fallback: if no assembly placements were found, render every shell once at identity
    if placements.is_empty() {
        let mut shell_ids: Vec<u64> = table.shell.keys().copied().collect();
        shell_ids.sort_unstable();
        for sh_id in shell_ids {
            placements.push((
                sh_id,
                RigidTransform::identity(),
                shell_colors.get(&sh_id).copied(),
            ));
        }
    }

    AssemblyGraph {
        solids_count,
        item_colors,
        shell_colors,
        placements,
    }
}

struct CachedShellMesh {
    /// Local-space vertices: [x, y, z]
    positions: Vec<[f64; 3]>,
    /// Local-space unit normals: [nx, ny, nz]
    normals: Vec<[f64; 3]>,
    /// Optional per-vertex face color override from STEP face-level STYLED_ITEM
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

fn min_curved_radius(shell: &CompressedShell<Point3, Curve3D, Surface>) -> f64 {
    let mut min_r = f64::INFINITY;
    for face in &shell.faces {
        if let Surface::ElementarySurface(es) = &face.surface {
            match es.as_ref() {
                ElementarySurface::Sphere(sph) => {
                    let r = sph.entity().0.radius().abs();
                    if r > 1e-6 && r.is_finite() {
                        min_r = min_r.min(r);
                    }
                }
                ElementarySurface::ToroidalSurface(tor) => {
                    let r = tor.entity().small_radius().min(tor.entity().large_radius()).abs();
                    if r > 1e-6 && r.is_finite() {
                        min_r = min_r.min(r);
                    }
                }
                _ => {}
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
                min_r = min_r.min(r);
            }
        }
    }
    min_r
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
    report(&format!("กำลังอ่านไฟล์ STEP ({mb:.1} MB)..."));

    let exchange = ruststep::parser::parse(trimmed)
        .map_err(|e| format!("ไม่สามารถอ่านโครงสร้างไฟล์ STEP ได้: {e}"))?;

    if exchange.data.is_empty() {
        return Err("ไม่พบส่วน DATA ในไฟล์ STEP (Missing DATA section)".to_string());
    }

    let (file_name, schema, description) = parse_header_metadata(&exchange.header);
    let data_section = &exchange.data[0];

    report(&format!(
        "กำลังจัดทำดัชนีข้อมูล STEP ({} entities)...",
        data_section.entities.len()
    ));

    let table = Table::from_data_section(data_section);
    let mut warnings: Vec<String> = Vec::new();

    if table.shell.is_empty() {
        return Err(
            "ไม่พบ CLOSED_SHELL หรือ OPEN_SHELL ในไฟล์ STEP นี้ (รองรับไฟล์ STEP แบบ B-Rep Solid/Shell)"
                .to_string(),
        );
    }

    let assembly = extract_assembly_and_colors(data_section, &table);

    // Collect unique shell IDs actually referenced by placements
    let mut needed_shells: Vec<u64> = assembly
        .placements
        .iter()
        .map(|(sh_id, _, _)| *sh_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    needed_shells.sort_unstable();

    // Scale tolerance gently for very large assemblies so they load quickly in browser WASM
    let total_raw_faces = table.face_surface.len();
    let complexity_scale = if total_raw_faces > 5000 {
        0.028
    } else if total_raw_faces > 1500 {
        0.015
    } else {
        0.007
    };
    let clamped_tol = relative_tolerance.clamp(0.01, 2.0);

    let mut shell_mesh_cache: HashMap<u64, CachedShellMesh> = HashMap::new();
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
                "กำลังสร้าง 3D Mesh ชิ้นส่วนที่ {} / {} (#{}, {} พื้นผิวทั้งหมด)...",
                idx + 1,
                total_shells,
                shell_id,
                total_raw_faces
            ));
        }

        let Some(shell_holder) = table.shell.get(shell_id) else {
            continue;
        };

        let compressed = match table.to_compressed_shell(shell_holder) {
            Ok(s) => s,
            Err(e) => {
                warnings.push(format!("ข้าม Shell #{shell_id}: แปลง B-Rep ไม่สำเร็จ ({e})"));
                continue;
            }
        };

        shells_count += 1;
        faces_count += compressed.faces.len();

        let vertex_diam = estimate_vertex_diameter(&compressed.vertices);
        let min_r = min_curved_radius(&compressed);

        let tess_result = catch_unwind(AssertUnwindSafe(|| {
            let base_diam = if vertex_diam > 1e-6 {
                vertex_diam
            } else if min_r.is_finite() {
                min_r * 2.0
            } else {
                10.0
            };
            let raw_tol = base_diam * complexity_scale * clamped_tol;
            let safe_max_tol = if min_r.is_finite() {
                (min_r * 0.45).max(1e-4)
            } else {
                f64::INFINITY
            };
            let abs_tol = raw_tol.min(safe_max_tol).max(1e-4);
            let fast = compressed.triangulation(abs_tol);
            let any_ok = fast.faces.iter().any(|f| f.surface.is_some());
            if any_ok || compressed.faces.len() > 80 {
                fast
            } else {
                compressed.robust_triangulation(abs_tol)
            }
        }));

        let poly_shell = match tess_result {
            Ok(ps) => ps,
            Err(_) => {
                warnings.push(format!(
                    "ข้าม Shell #{shell_id}: เกิดข้อผิดพลาดขณะสร้าง Mesh (degenerate geometry)"
                ));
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
                .add_naive_normals(false);

            let face_color = shell_holder.cfs_faces.get(face_i).and_then(|ph| match ph {
                ruststep::tables::PlaceHolder::Ref(Name::Entity(fid)) => {
                    assembly.item_colors.get(fid).copied()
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
        assembly.placements.len()
    ));

    let has_colors = !assembly.item_colors.is_empty()
        || !assembly.shell_colors.is_empty()
        || assembly.placements.iter().any(|(_, _, c)| c.is_some());

    let mut positions: Vec<f32> = Vec::new();
    let mut normals: Vec<f32> = Vec::new();
    let mut colors: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut bbox_min = [f32::INFINITY; 3];
    let mut bbox_max = [f32::NEG_INFINITY; 3];
    let mut instances_count = 0usize;

    let default_rgb = [0.72f32, 0.76f32, 0.82f32];

    for &(shell_id, xform, color_opt) in &assembly.placements {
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
        file_name,
        schema,
        description,
        solids_count: assembly.solids_count,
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
