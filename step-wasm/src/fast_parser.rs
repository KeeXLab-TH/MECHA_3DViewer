use ruststep::ast::{EntityInstance, Name, Parameter, SubSuperRecord};
use ruststep::tables::PlaceHolder;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use truck_stepio::r#in::{
    Axis2Placement3dHolder, BSplineCurveWithKnotsHolder, BSplineSurfaceWithKnotsHolder,
    BezierCurveHolder, BezierSurfaceHolder, CartesianPointHolder, CircleHolder, DirectionHolder,
    EdgeCurveHolder, EdgeLoopHolder, FaceBoundHolder, FaceSurfaceHolder, LineHolder,
    NonRationalBSplineCurveHolder, NonRationalBSplineSurfaceHolder, OrientedEdgeHolder,
    QuasiUniformCurveHolder, QuasiUniformSurfaceHolder, RationalBSplineCurveHolder,
    RationalBSplineSurfaceHolder, ShellHolder, Table, UniformCurveHolder, UniformSurfaceHolder,
    VectorHolder, VertexPointHolder,
};

#[derive(Debug, Clone, Copy)]
pub struct RigidTransform {
    /// Columns: x_axis, y_axis, z_axis
    pub rot: [[f64; 3]; 3],
    pub trans: [f64; 3],
}

impl RigidTransform {
    pub fn identity() -> Self {
        Self {
            rot: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            trans: [0.0, 0.0, 0.0],
        }
    }

    pub fn from_axis2(origin: [f64; 3], z_dir: Option<[f64; 3]>, x_ref: Option<[f64; 3]>) -> Self {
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

    pub fn inverse(&self) -> Self {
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

    pub fn mul(&self, rhs: &Self) -> Self {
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
    pub fn transform_point(&self, p: [f64; 3]) -> [f64; 3] {
        let r = self.rot;
        [
            r[0][0] * p[0] + r[1][0] * p[1] + r[2][0] * p[2] + self.trans[0],
            r[0][1] * p[0] + r[1][1] * p[1] + r[2][1] * p[2] + self.trans[1],
            r[0][2] * p[0] + r[1][2] * p[1] + r[2][2] * p[2] + self.trans[2],
        ]
    }

    #[inline]
    pub fn transform_vec(&self, v: [f64; 3]) -> [f64; 3] {
        let r = self.rot;
        [
            r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2],
            r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2],
            r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2],
        ]
    }
}

#[inline]
pub fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
pub fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
pub fn normalize3(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-12 && len.is_finite() {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        fallback
    }
}

pub struct ParsedStepScene {
    pub file_name: String,
    pub schema: String,
    pub description: String,
    pub solids_count: usize,
    pub table: Table,
    pub item_colors: HashMap<u64, [f32; 3]>,
    pub shell_colors: HashMap<u64, [f32; 3]>,
    pub placements: Vec<(u64, RigidTransform, Option<[f32; 3]>)>,
}

/// Zero-copy byte cursor for fast ISO-10303-21 scanning
struct Cursor<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Cursor<'a> {
    #[inline]
    fn new(s: &'a str) -> Self {
        Self {
            b: s.as_bytes(),
            i: 0,
        }
    }

    #[inline]
    fn skip_ws(&mut self) {
        let len = self.b.len();
        while self.i < len {
            let c = self.b[self.i];
            if c <= b' ' {
                self.i += 1;
            } else if c == b'/' && self.i + 1 < len && self.b[self.i + 1] == b'*' {
                self.i += 2;
                while self.i + 1 < len {
                    if self.b[self.i] == b'*' && self.b[self.i + 1] == b'/' {
                        self.i += 2;
                        break;
                    }
                    self.i += 1;
                }
            } else {
                break;
            }
        }
    }

    #[inline]
    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.b.get(self.i).copied()
    }

    #[inline]
    fn eat(&mut self, ch: u8) -> bool {
        self.skip_ws();
        if self.b.get(self.i) == Some(&ch) {
            self.i += 1;
            true
        } else {
            false
        }
    }

    #[inline]
    fn read_u64(&mut self) -> Option<u64> {
        self.skip_ws();
        let start = self.i;
        let mut val: u64 = 0;
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c.is_ascii_digit() {
                val = val.wrapping_mul(10).wrapping_add((c - b'0') as u64);
                self.i += 1;
            } else {
                break;
            }
        }
        if self.i > start {
            Some(val)
        } else {
            None
        }
    }

    #[inline]
    fn read_ref(&mut self) -> Option<u64> {
        if !self.eat(b'#') {
            return None;
        }
        self.read_u64()
    }

    #[inline]
    fn read_opt_ref(&mut self) -> Option<Option<u64>> {
        match self.peek()? {
            b'$' | b'*' => {
                self.i += 1;
                Some(None)
            }
            b'#' => {
                self.i += 1;
                Some(Some(self.read_u64()?))
            }
            _ => None,
        }
    }

    #[inline]
    fn skip_string(&mut self) -> bool {
        self.skip_ws();
        if self.b.get(self.i) != Some(&b'\'') {
            return false;
        }
        self.i += 1;
        let len = self.b.len();
        while self.i < len {
            if self.b[self.i] == b'\'' {
                if self.i + 1 < len && self.b[self.i + 1] == b'\'' {
                    self.i += 2;
                    continue;
                }
                self.i += 1;
                return true;
            }
            self.i += 1;
        }
        false
    }

    fn read_string(&mut self) -> Option<String> {
        self.skip_ws();
        if self.b.get(self.i) != Some(&b'\'') {
            return None;
        }
        self.i += 1;
        let start = self.i;
        let len = self.b.len();
        let mut has_escape = false;
        while self.i < len {
            if self.b[self.i] == b'\'' {
                if self.i + 1 < len && self.b[self.i + 1] == b'\'' {
                    has_escape = true;
                    self.i += 2;
                    continue;
                }
                let raw = std::str::from_utf8(&self.b[start..self.i]).ok()?;
                self.i += 1;
                if !has_escape {
                    return Some(raw.to_string());
                } else {
                    return Some(raw.replace("''", "'"));
                }
            }
            self.i += 1;
        }
        None
    }

    #[inline]
    fn read_f64(&mut self) -> Option<f64> {
        self.skip_ws();
        let start = self.i;
        let len = self.b.len();
        while self.i < len {
            let c = self.b[self.i];
            if c.is_ascii_digit()
                || c == b'.'
                || c == b'+'
                || c == b'-'
                || c == b'e'
                || c == b'E'
            {
                self.i += 1;
            } else {
                break;
            }
        }
        if self.i == start {
            return None;
        }
        let s = unsafe { std::str::from_utf8_unchecked(&self.b[start..self.i]) };
        s.parse::<f64>().ok()
    }

    #[inline]
    fn read_bool(&mut self) -> Option<bool> {
        self.skip_ws();
        if self.i + 3 <= self.b.len() && self.b[self.i] == b'.' && self.b[self.i + 2] == b'.' {
            let flag = self.b[self.i + 1];
            if flag == b'T' || flag == b't' {
                self.i += 3;
                return Some(true);
            } else if flag == b'F' || flag == b'f' {
                self.i += 3;
                return Some(false);
            }
        }
        None
    }

    #[inline]
    fn read_ident(&mut self) -> &'a str {
        self.skip_ws();
        let start = self.i;
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c.is_ascii_alphanumeric() || c == b'_' {
                self.i += 1;
            } else {
                break;
            }
        }
        unsafe { std::str::from_utf8_unchecked(&self.b[start..self.i]) }
    }

    fn read_f64_list(&mut self) -> Option<Vec<f64>> {
        if !self.eat(b'(') {
            return None;
        }
        let mut out = Vec::with_capacity(3);
        if self.eat(b')') {
            return Some(out);
        }
        loop {
            out.push(self.read_f64()?);
            if self.eat(b',') {
                continue;
            }
            if self.eat(b')') {
                return Some(out);
            }
            return None;
        }
    }

    fn read_ref_list(&mut self) -> Option<Vec<u64>> {
        if !self.eat(b'(') {
            return None;
        }
        let mut out = Vec::with_capacity(4);
        if self.eat(b')') {
            return Some(out);
        }
        loop {
            out.push(self.read_ref()?);
            if self.eat(b',') {
                continue;
            }
            if self.eat(b')') {
                return Some(out);
            }
            return None;
        }
    }

    fn skip_enum_or_token(&mut self) -> bool {
        self.skip_ws();
        if self.i >= self.b.len() {
            return false;
        }
        if self.b[self.i] == b'.' {
            self.i += 1;
            while self.i < self.b.len() && self.b[self.i] != b'.' {
                self.i += 1;
            }
            if self.i < self.b.len() {
                self.i += 1;
                return true;
            }
            return false;
        }
        if self.b[self.i] == b'$' || self.b[self.i] == b'*' {
            self.i += 1;
            return true;
        }
        false
    }
}

#[inline]
fn ref_ph<T>(id: u64) -> PlaceHolder<T> {
    PlaceHolder::Ref(Name::Entity(id))
}

fn parse_header_fast(header_str: &str) -> (String, String, String) {
    let mut file_name = String::new();
    let mut schema = String::new();
    let mut description = String::new();

    for stmt in StatementIter::new(header_str) {
        let mut cur = Cursor::new(stmt);
        let kw = cur.read_ident();
        if !cur.eat(b'(') {
            continue;
        }
        match kw {
            "FILE_NAME" => {
                if let Some(s) = cur.read_string() {
                    file_name = s;
                }
            }
            "FILE_SCHEMA" => {
                if cur.eat(b'(') {
                    if let Some(s) = cur.read_string() {
                        schema = s;
                    }
                }
            }
            "FILE_DESCRIPTION" => {
                if cur.eat(b'(') {
                    if let Some(s) = cur.read_string() {
                        description = s;
                    }
                }
            }
            _ => {}
        }
    }
    (file_name, schema, description)
}

/// Iterates over semicolon-terminated STEP statements, ignoring `;` inside `'...'` strings and `/* ... */` comments
struct StatementIter<'a> {
    s: &'a str,
    b: &'a [u8],
    pos: usize,
}

impl<'a> StatementIter<'a> {
    fn new(s: &'a str) -> Self {
        Self {
            s,
            b: s.as_bytes(),
            pos: 0,
        }
    }
}

impl<'a> Iterator for StatementIter<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<Self::Item> {
        let len = self.b.len();
        // Skip leading whitespace and comments
        while self.pos < len {
            let c = self.b[self.pos];
            if c <= b' ' {
                self.pos += 1;
            } else if c == b'/' && self.pos + 1 < len && self.b[self.pos + 1] == b'*' {
                self.pos += 2;
                while self.pos + 1 < len {
                    if self.b[self.pos] == b'*' && self.b[self.pos + 1] == b'/' {
                        self.pos += 2;
                        break;
                    }
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
        if self.pos >= len {
            return None;
        }
        let start = self.pos;
        let mut in_str = false;
        while self.pos < len {
            let c = self.b[self.pos];
            if in_str {
                if c == b'\'' {
                    if self.pos + 1 < len && self.b[self.pos + 1] == b'\'' {
                        self.pos += 2;
                        continue;
                    }
                    in_str = false;
                }
                self.pos += 1;
            } else {
                if c == b'\'' {
                    in_str = true;
                    self.pos += 1;
                } else if c == b'/' && self.pos + 1 < len && self.b[self.pos + 1] == b'*' {
                    self.pos += 2;
                    while self.pos + 1 < len {
                        if self.b[self.pos] == b'*' && self.b[self.pos + 1] == b'/' {
                            self.pos += 2;
                            break;
                        }
                        self.pos += 1;
                    }
                } else if c == b';' {
                    let end = self.pos + 1;
                    self.pos = end;
                    return Some(&self.s[start..end]);
                } else {
                    self.pos += 1;
                }
            }
        }
        None
    }
}

fn find_section<'a>(content: &'a str, start_marker: &str, end_marker: &str) -> Option<&'a str> {
    let start_idx = content.find(start_marker)?;
    let after_start = start_idx + start_marker.len();
    let rest = &content[after_start..];
    let end_rel = rest.find(end_marker)?;
    Some(&rest[..end_rel])
}

fn parse_complex_rel_transform(stmt: &str) -> Option<(u64, u64, u64)> {
    // Fast scan for REPRESENTATION_RELATIONSHIP(..., #r1, #r2) + REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#idt)
    let rr_pos = stmt.find("REPRESENTATION_RELATIONSHIP")?;
    let mut cur = Cursor::new(&stmt[rr_pos + "REPRESENTATION_RELATIONSHIP".len()..]);
    if !cur.eat(b'(') {
        return None;
    }
    if !cur.skip_string() || !cur.eat(b',') {
        return None;
    }
    if !cur.skip_string() || !cur.eat(b',') {
        return None;
    }
    let r1 = cur.read_ref()?;
    if !cur.eat(b',') {
        return None;
    }
    let r2 = cur.read_ref()?;

    let tr_pos = stmt.find("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")?;
    let mut tcur =
        Cursor::new(&stmt[tr_pos + "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION".len()..]);
    if !tcur.eat(b'(') {
        return None;
    }
    let idt = tcur.read_ref()?;
    Some((r1, r2, idt))
}

fn recover_complex_bspline(id: u64, records: &[ruststep::ast::Record], table: &mut Table) {
    let find_list = |name: &str| -> Option<&Vec<Parameter>> {
        records.iter().find_map(|r| {
            if r.name == name {
                if let Parameter::List(list) = &r.parameter {
                    return Some(list);
                }
            }
            None
        })
    };
    let has_rec = |name: &str| records.iter().any(|r| r.name == name);

    let label = find_list("REPRESENTATION_ITEM")
        .cloned()
        .unwrap_or_else(|| vec![Parameter::String(String::new())]);

    if let Some(bsp_params) = find_list("B_SPLINE_CURVE") {
        let weights: Option<Vec<f64>> = find_list("RATIONAL_B_SPLINE_CURVE")
            .and_then(|w| w.first())
            .and_then(|p| Deserialize::deserialize(p).ok());

        if let Some(knots_params) = find_list("B_SPLINE_CURVE_WITH_KNOTS") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            params.extend(knots_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<BSplineCurveWithKnotsHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_curve.insert(
                        id,
                        RationalBSplineCurveHolder {
                            non_rational_b_spline_curve: PlaceHolder::Owned(
                                NonRationalBSplineCurveHolder::BSplineCurveWithKnots(holder),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.b_spline_curve_with_knots.insert(id, holder);
                }
            }
        } else if has_rec("BEZIER_CURVE") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<BezierCurveHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_curve.insert(
                        id,
                        RationalBSplineCurveHolder {
                            non_rational_b_spline_curve: PlaceHolder::Owned(
                                NonRationalBSplineCurveHolder::BezierCurve(holder),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.bezier_curve.insert(id, holder);
                }
            }
        } else if has_rec("QUASI_UNIFORM_CURVE") {
            let mut params = vec![label.into_iter().next().unwrap_or(Parameter::String(String::new()))];
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<QuasiUniformCurveHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_curve.insert(
                        id,
                        RationalBSplineCurveHolder {
                            non_rational_b_spline_curve: PlaceHolder::Owned(
                                NonRationalBSplineCurveHolder::QuasiUniformCurve(holder),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.quasi_uniform_curve.insert(id, holder);
                }
            }
        } else if has_rec("UNIFORM_CURVE") {
            let mut params = vec![label.into_iter().next().unwrap_or(Parameter::String(String::new()))];
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<UniformCurveHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_curve.insert(
                        id,
                        RationalBSplineCurveHolder {
                            non_rational_b_spline_curve: PlaceHolder::Owned(
                                NonRationalBSplineCurveHolder::UniformCurve(holder),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.uniform_curve.insert(id, holder);
                }
            }
        }
    } else if let Some(bsp_params) = find_list("B_SPLINE_SURFACE") {
        let weights: Option<Vec<Vec<f64>>> = find_list("RATIONAL_B_SPLINE_SURFACE")
            .and_then(|w| w.first())
            .and_then(|p| Deserialize::deserialize(p).ok());

        if let Some(knots_params) = find_list("B_SPLINE_SURFACE_WITH_KNOTS") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            params.extend(knots_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<BSplineSurfaceWithKnotsHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_surface.insert(
                        id,
                        RationalBSplineSurfaceHolder {
                            non_rational_b_spline_surface: PlaceHolder::Owned(
                                NonRationalBSplineSurfaceHolder::BSplineSurfaceWithKnots(Box::new(holder)),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.b_spline_surface_with_knots.insert(id, holder);
                }
            }
        } else if has_rec("BEZIER_SURFACE") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<BezierSurfaceHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_surface.insert(
                        id,
                        RationalBSplineSurfaceHolder {
                            non_rational_b_spline_surface: PlaceHolder::Owned(
                                NonRationalBSplineSurfaceHolder::BezierSurface(Box::new(holder)),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.bezier_surface.insert(id, holder);
                }
            }
        } else if has_rec("QUASI_UNIFORM_SURFACE") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<QuasiUniformSurfaceHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_surface.insert(
                        id,
                        RationalBSplineSurfaceHolder {
                            non_rational_b_spline_surface: PlaceHolder::Owned(
                                NonRationalBSplineSurfaceHolder::QuasiUniformSurface(Box::new(holder)),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.quasi_uniform_surface.insert(id, holder);
                }
            }
        } else if has_rec("UNIFORM_SURFACE") {
            let mut params = label;
            params.extend(bsp_params.iter().cloned());
            if let Ok(holder) =
                Deserialize::deserialize(&Parameter::List(params)) as Result<UniformSurfaceHolder, _>
            {
                table.dummy.remove(&id);
                if let Some(weights_data) = weights {
                    table.rational_b_spline_surface.insert(
                        id,
                        RationalBSplineSurfaceHolder {
                            non_rational_b_spline_surface: PlaceHolder::Owned(
                                NonRationalBSplineSurfaceHolder::UniformSurface(Box::new(holder)),
                            ),
                            weights_data,
                        },
                    );
                } else {
                    table.uniform_surface.insert(id, holder);
                }
            }
        }
    }
}

fn push_via_ruststep_fallback(stmt: &str, table: &mut Table) {
    let trimmed = stmt.trim();
    let parsed = ruststep::parser::exchange::entity_instance(trimmed)
        .map(|(_, inst)| inst)
        .or_else(|_| trimmed.parse::<EntityInstance>());
    if let Ok(inst) = parsed {
        let _ = table.push_instance(&inst);
        if let EntityInstance::Complex {
            id,
            subsuper: SubSuperRecord(ref records),
        } = inst
        {
            if table.dummy.contains_key(&id) {
                recover_complex_bspline(id, records, table);
            }
        }
    }
}

pub fn parse_step_fast<F>(content: &str, report: &mut F) -> Result<ParsedStepScene, String>
where
    F: FnMut(&str),
{
    let header_slice = find_section(content, "HEADER;", "ENDSEC;").unwrap_or("");
    let (file_name, schema, description) = parse_header_fast(header_slice);

    let data_slice = find_section(content, "DATA;", "ENDSEC;")
        .ok_or_else(|| "ไม่พบส่วน DATA ในไฟล์ STEP (Missing DATA section)".to_string())?;

    // Estimate entity count for pre-sizing hash maps (avg ~95 bytes per STEP line)
    let est_entities = (data_slice.len() / 95).max(64);
    let mut table = Table::default();
    table.cartesian_point.reserve(est_entities / 3);
    table.direction.reserve(est_entities / 8);
    table.oriented_edge.reserve(est_entities / 5);
    table.edge_curve.reserve(est_entities / 10);
    table.vertex_point.reserve(est_entities / 10);
    table.edge_loop.reserve(est_entities / 25);
    table.face_bound.reserve(est_entities / 25);
    table.face_surface.reserve(est_entities / 40);

    // Lightweight maps for assembly transforms & colors (zero extra pass!)
    let mut points: HashMap<u64, [f64; 3]> = HashMap::with_capacity(est_entities / 3);
    let mut dirs: HashMap<u64, [f64; 3]> = HashMap::with_capacity(est_entities / 8);
    let mut axis2s: HashMap<u64, (u64, Option<u64>, Option<u64>)> =
        HashMap::with_capacity(est_entities / 25);

    let mut solid_to_shells: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut solids_count = 0usize;

    let mut rep_items: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut rep_links: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut idt_map: HashMap<u64, (u64, u64)> = HashMap::new();
    let mut raw_rel_transforms: Vec<(u64, u64, u64)> = Vec::new();

    let mut colour_rgb: HashMap<u64, [f32; 3]> = HashMap::new();
    let mut fill_area_colour: HashMap<u64, u64> = HashMap::new();
    let mut fill_area_style: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut surface_style_fill: HashMap<u64, u64> = HashMap::new();
    let mut surface_side_style: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut surface_style_usage: HashMap<u64, u64> = HashMap::new();
    let mut pres_style_assign: HashMap<u64, Vec<u64>> = HashMap::new();
    let mut styled_items: Vec<(Vec<u64>, u64)> = Vec::new();

    let mut entity_count = 0usize;

    for stmt in StatementIter::new(data_slice) {
        let mut cur = Cursor::new(stmt);
        let Some(id) = cur.read_ref() else {
            continue;
        };
        if !cur.eat(b'=') {
            continue;
        }
        entity_count += 1;

        let Some(next_ch) = cur.peek() else {
            continue;
        };

        // Complex entity: #id = ( ... );
        if next_ch == b'(' {
            if stmt.contains("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION") {
                if let Some(triple) = parse_complex_rel_transform(stmt) {
                    raw_rel_transforms.push(triple);
                }
            } else if stmt.contains("RATIONAL_B_SPLINE_CURVE")
                || stmt.contains("RATIONAL_B_SPLINE_SURFACE")
                || stmt.contains("B_SPLINE_CURVE")
                || stmt.contains("B_SPLINE_SURFACE")
            {
                push_via_ruststep_fallback(stmt, &mut table);
            }
            continue;
        }

        let kw = cur.read_ident();
        let handled = match kw {
            "CARTESIAN_POINT" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let coords = cur.read_f64_list()?;
                if coords.len() >= 3 {
                    points.insert(id, [coords[0], coords[1], coords[2]]);
                }
                table.cartesian_point.insert(
                    id,
                    CartesianPointHolder {
                        label: String::new(),
                        coordinates: coords,
                    },
                );
                Some(())
            })()
            .is_some(),

            "DIRECTION" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let ratios = cur.read_f64_list()?;
                if ratios.len() >= 3 {
                    dirs.insert(id, [ratios[0], ratios[1], ratios[2]]);
                }
                table.direction.insert(
                    id,
                    DirectionHolder {
                        label: String::new(),
                        direction_ratios: ratios,
                    },
                );
                Some(())
            })()
            .is_some(),

            "VECTOR" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let dir_id = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let mag = cur.read_f64()?;
                table.vector.insert(
                    id,
                    VectorHolder {
                        label: String::new(),
                        orientation: ref_ph(dir_id),
                        magnitude: mag,
                    },
                );
                Some(())
            })()
            .is_some(),

            "AXIS2_PLACEMENT_3D" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let loc_id = cur.read_ref()?;
                let axis_id = if cur.eat(b',') {
                    cur.read_opt_ref()?
                } else {
                    None
                };
                let ref_id = if cur.eat(b',') {
                    cur.read_opt_ref()?
                } else {
                    None
                };
                axis2s.insert(id, (loc_id, axis_id, ref_id));
                table.axis2_placement_3d.insert(
                    id,
                    Axis2Placement3dHolder {
                        label: String::new(),
                        location: ref_ph(loc_id),
                        axis: axis_id.map(ref_ph),
                        ref_direction: ref_id.map(ref_ph),
                    },
                );
                Some(())
            })()
            .is_some(),

            "LINE" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let pnt = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let dir = cur.read_ref()?;
                table.line.insert(
                    id,
                    LineHolder {
                        label: String::new(),
                        pnt: ref_ph(pnt),
                        dir: ref_ph(dir),
                    },
                );
                Some(())
            })()
            .is_some(),

            "CIRCLE" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let pos = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let radius = cur.read_f64()?;
                table.circle.insert(
                    id,
                    CircleHolder {
                        label: String::new(),
                        position: ref_ph(pos),
                        radius,
                    },
                );
                Some(())
            })()
            .is_some(),

            "VERTEX_POINT" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let pt = cur.read_ref()?;
                table.vertex_point.insert(
                    id,
                    VertexPointHolder {
                        label: String::new(),
                        vertex_geometry: ref_ph(pt),
                    },
                );
                Some(())
            })()
            .is_some(),

            "ORIENTED_EDGE" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let _ = cur.read_opt_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let _ = cur.read_opt_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let edge_id = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let orientation = cur.read_bool()?;
                table.oriented_edge.insert(
                    id,
                    OrientedEdgeHolder {
                        label: String::new(),
                        edge_element: ref_ph(edge_id),
                        orientation,
                    },
                );
                Some(())
            })()
            .is_some(),

            "EDGE_CURVE" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let v1 = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let v2 = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let geom = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let same_sense = cur.read_bool()?;
                table.edge_curve.insert(
                    id,
                    EdgeCurveHolder {
                        label: String::new(),
                        edge_start: ref_ph(v1),
                        edge_end: ref_ph(v2),
                        edge_geometry: ref_ph(geom),
                        same_sense,
                    },
                );
                Some(())
            })()
            .is_some(),

            "EDGE_LOOP" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let list = cur.read_ref_list()?;
                table.edge_loop.insert(
                    id,
                    EdgeLoopHolder {
                        label: String::new(),
                        edge_list: list.into_iter().map(ref_ph).collect(),
                    },
                );
                Some(())
            })()
            .is_some(),

            "FACE_BOUND" | "FACE_OUTER_BOUND" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let bound_id = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let orientation = cur.read_bool()?;
                table.face_bound.insert(
                    id,
                    FaceBoundHolder {
                        label: String::new(),
                        bound: ref_ph(bound_id),
                        orientation,
                    },
                );
                Some(())
            })()
            .is_some(),

            "ADVANCED_FACE" | "FACE_SURFACE" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let bounds = cur.read_ref_list()?;
                if !cur.eat(b',') {
                    return None;
                }
                let geom = cur.read_ref()?;
                if !cur.eat(b',') {
                    return None;
                }
                let same_sense = cur.read_bool()?;
                table.face_surface.insert(
                    id,
                    FaceSurfaceHolder {
                        label: String::new(),
                        bounds: bounds.into_iter().map(ref_ph).collect(),
                        face_geometry: ref_ph(geom),
                        same_sense,
                    },
                );
                Some(())
            })()
            .is_some(),

            "CLOSED_SHELL" | "OPEN_SHELL" => (|| -> Option<()> {
                if !cur.eat(b'(') || !cur.skip_string() || !cur.eat(b',') {
                    return None;
                }
                let faces = cur.read_ref_list()?;
                table.shell.insert(
                    id,
                    ShellHolder {
                        label: String::new(),
                        cfs_faces: faces.into_iter().map(ref_ph).collect(),
                    },
                );
                Some(())
            })()
            .is_some(),

            // Remaining geometry entities handled accurately by truck-stepio's ruststep deserializer (~2-3% of lines!)
            "PLANE"
            | "CYLINDRICAL_SURFACE"
            | "CONICAL_SURFACE"
            | "SPHERICAL_SURFACE"
            | "TOROIDAL_SURFACE"
            | "B_SPLINE_SURFACE_WITH_KNOTS"
            | "UNIFORM_SURFACE"
            | "QUASI_UNIFORM_SURFACE"
            | "BEZIER_SURFACE"
            | "SURFACE_OF_LINEAR_EXTRUSION"
            | "SURFACE_OF_REVOLUTION"
            | "B_SPLINE_CURVE_WITH_KNOTS"
            | "BEZIER_CURVE"
            | "QUASI_UNIFORM_CURVE"
            | "UNIFORM_CURVE"
            | "POLYLINE"
            | "ELLIPSE"
            | "HYPERBOLA"
            | "PARABOLA"
            | "PCURVE"
            | "SURFACE_CURVE"
            | "SEAM_CURVE"
            | "PLACEMENT"
            | "AXIS1_PLACEMENT"
            | "AXIS2_PLACEMENT_2D"
            | "ORIENTED_FACE"
            | "ORIENTED_OPEN_SHELL"
            | "ORIENTED_CLOSED_SHELL"
            | "DEFINITIONAL_REPRESENTATION" => {
                push_via_ruststep_fallback(stmt, &mut table);
                true
            }

            // Assembly hierarchy & solids (fast zero-copy!)
            "MANIFOLD_SOLID_BREP" | "FACETED_BREP" => {
                solids_count += 1;
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(sh) = cur.read_ref() {
                        solid_to_shells.insert(id, vec![sh]);
                    }
                }
                true
            }

            "BREP_WITH_VOIDS" => {
                solids_count += 1;
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    let mut shells = Vec::new();
                    if let Some(outer) = cur.read_ref() {
                        shells.push(outer);
                    }
                    if cur.eat(b',') {
                        if let Some(voids) = cur.read_ref_list() {
                            shells.extend(voids);
                        }
                    }
                    if !shells.is_empty() {
                        solid_to_shells.insert(id, shells);
                    }
                }
                true
            }

            "SHELL_BASED_SURFACE_MODEL" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(shells) = cur.read_ref_list() {
                        if !shells.is_empty() {
                            solid_to_shells.insert(id, shells);
                        }
                    }
                }
                true
            }

            "SHAPE_REPRESENTATION"
            | "ADVANCED_BREP_SHAPE_REPRESENTATION"
            | "MANIFOLD_SURFACE_SHAPE_REPRESENTATION"
            | "FACETED_BREP_SHAPE_REPRESENTATION" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(items) = cur.read_ref_list() {
                        rep_items.insert(id, items);
                    }
                }
                true
            }

            "SHAPE_REPRESENTATION_RELATIONSHIP" => {
                if cur.eat(b'(')
                    && cur.skip_string()
                    && cur.eat(b',')
                    && cur.skip_string()
                    && cur.eat(b',')
                {
                    if let Some(r1) = cur.read_ref() {
                        if cur.eat(b',') {
                            if let Some(r2) = cur.read_ref() {
                                rep_links.entry(r1).or_default().push(r2);
                                rep_links.entry(r2).or_default().push(r1);
                            }
                        }
                    }
                }
                true
            }

            "ITEM_DEFINED_TRANSFORMATION" => {
                if cur.eat(b'(')
                    && cur.skip_string()
                    && cur.eat(b',')
                    && cur.skip_string()
                    && cur.eat(b',')
                {
                    if let Some(a1) = cur.read_ref() {
                        if cur.eat(b',') {
                            if let Some(a2) = cur.read_ref() {
                                idt_map.insert(id, (a1, a2));
                            }
                        }
                    }
                }
                true
            }

            // Colors & styles (fast zero-copy!)
            "COLOUR_RGB" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let (Some(r), true, Some(g), true, Some(b)) = (
                        cur.read_f64(),
                        cur.eat(b','),
                        cur.read_f64(),
                        cur.eat(b','),
                        cur.read_f64(),
                    ) {
                        colour_rgb.insert(
                            id,
                            [
                                r.clamp(0.0, 1.0) as f32,
                                g.clamp(0.0, 1.0) as f32,
                                b.clamp(0.0, 1.0) as f32,
                            ],
                        );
                    }
                }
                true
            }

            "DRAUGHTING_PRE_DEFINED_COLOUR" => {
                if cur.eat(b'(') {
                    if let Some(name) = cur.read_string() {
                        let rgb = match name.to_lowercase().as_str() {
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
                            colour_rgb.insert(id, c);
                        }
                    }
                }
                true
            }

            "FILL_AREA_STYLE_COLOUR" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(c_id) = cur.read_ref() {
                        fill_area_colour.insert(id, c_id);
                    }
                }
                true
            }

            "FILL_AREA_STYLE" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(list) = cur.read_ref_list() {
                        fill_area_style.insert(id, list);
                    }
                }
                true
            }

            "SURFACE_STYLE_FILL_AREA" => {
                if cur.eat(b'(') {
                    if let Some(fas_id) = cur.read_ref() {
                        surface_style_fill.insert(id, fas_id);
                    }
                }
                true
            }

            "SURFACE_SIDE_STYLE" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(list) = cur.read_ref_list() {
                        surface_side_style.insert(id, list);
                    }
                }
                true
            }

            "SURFACE_STYLE_USAGE" => {
                if cur.eat(b'(') && cur.skip_enum_or_token() && cur.eat(b',') {
                    if let Some(sss_id) = cur.read_ref() {
                        surface_style_usage.insert(id, sss_id);
                    }
                }
                true
            }

            "PRESENTATION_STYLE_ASSIGNMENT" => {
                if cur.eat(b'(') {
                    if let Some(list) = cur.read_ref_list() {
                        pres_style_assign.insert(id, list);
                    }
                }
                true
            }

            "STYLED_ITEM" | "OVER_RIDING_STYLED_ITEM" => {
                if cur.eat(b'(') && cur.skip_string() && cur.eat(b',') {
                    if let Some(styles) = cur.read_ref_list() {
                        if cur.eat(b',') {
                            if let Some(target_id) = cur.read_ref() {
                                styled_items.push((styles, target_id));
                            }
                        }
                    }
                }
                true
            }

            // Skip all non-geometric metadata entities in O(1)!
            _ => true,
        };

        // Safety fallback if any fast-path entity had unusual syntax
        if !handled {
            push_via_ruststep_fallback(stmt, &mut table);
        }
    }

    report(&format!(
        "อ่านโครงสร้างเสร็จแล้ว ({entity_count} entities, {} shells) กำลังเชื่อมสีและตำแหน่งประกอบ...",
        table.shell.len()
    ));

    // Resolve colors: STYLED_ITEM -> face / solid / shell / rep RGB
    let resolve_style_rgb = |style_id: u64| -> Option<[f32; 3]> {
        let mut stack = vec![style_id];
        let mut visited = HashSet::new();
        while let Some(cur_id) = stack.pop() {
            if !visited.insert(cur_id) {
                continue;
            }
            if let Some(&rgb) = colour_rgb.get(&cur_id) {
                return Some(rgb);
            }
            if let Some(&next) = fill_area_colour.get(&cur_id) {
                stack.push(next);
            }
            if let Some(list) = fill_area_style.get(&cur_id) {
                stack.extend(list.iter().copied());
            }
            if let Some(&next) = surface_style_fill.get(&cur_id) {
                stack.push(next);
            }
            if let Some(list) = surface_side_style.get(&cur_id) {
                stack.extend(list.iter().copied());
            }
            if let Some(&next) = surface_style_usage.get(&cur_id) {
                stack.push(next);
            }
            if let Some(list) = pres_style_assign.get(&cur_id) {
                stack.extend(list.iter().copied());
            }
        }
        None
    };

    let mut item_colors: HashMap<u64, [f32; 3]> = HashMap::with_capacity(styled_items.len());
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

    // Build assembly tree
    let mut children_map: HashMap<u64, Vec<(u64, RigidTransform)>> = HashMap::new();
    let mut has_parent: HashSet<u64> = HashSet::new();

    for &(r1, r2, idt_id) in &raw_rel_transforms {
        let Some(&(a1, a2)) = idt_map.get(&idt_id) else {
            continue;
        };

        let r1_items = rep_items.get(&r1);
        let r2_items = rep_items.get(&r2);
        let a1_in_r1 = r1_items.map_or(false, |v| v.contains(&a1));
        let a2_in_r2 = r2_items.map_or(false, |v| v.contains(&a2));
        let a1_in_r2 = r2_items.map_or(false, |v| v.contains(&a1));
        let a2_in_r1 = r1_items.map_or(false, |v| v.contains(&a2));

        let (parent_rep, child_rep, parent_axis, child_axis) = if a1_in_r1 && a2_in_r2 {
            (r1, r2, a1, a2)
        } else if a1_in_r2 && a2_in_r1 {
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
        let mut roots: Vec<u64> = children_map
            .keys()
            .copied()
            .filter(|id| !has_parent.contains(id))
            .collect();
        roots.sort_unstable();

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

    Ok(ParsedStepScene {
        file_name,
        schema,
        description,
        solids_count,
        table,
        item_colors,
        shell_colors,
        placements,
    })
}
