export interface SampleStep {
  id: string;
  label: string;
  fileName: string;
  content: string;
}

const SAMPLE_BLOCK_AP214 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('STEP AP214 Mounting Block Sample'),'2;1');
FILE_NAME('mounting_block_ap214.step','2026-12-18T11:00:00',('CAD Demo'),('STEP Viewer'),'Rust-WASM-Sample','STEP-Viewer','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = APPLICATION_CONTEXT('automotive design');
#2 = MANIFOLD_SOLID_BREP('MountingBlock', #300);

/* 8 Corner Points (80 x 50 x 30 mm) */
#10 = CARTESIAN_POINT('P0', (0.0, 0.0, 0.0));
#11 = CARTESIAN_POINT('P1', (80.0, 0.0, 0.0));
#12 = CARTESIAN_POINT('P2', (80.0, 50.0, 0.0));
#13 = CARTESIAN_POINT('P3', (0.0, 50.0, 0.0));
#14 = CARTESIAN_POINT('P4', (0.0, 0.0, 30.0));
#15 = CARTESIAN_POINT('P5', (80.0, 0.0, 30.0));
#16 = CARTESIAN_POINT('P6', (80.0, 50.0, 30.0));
#17 = CARTESIAN_POINT('P7', (0.0, 50.0, 30.0));

#20 = VERTEX_POINT('V0', #10);
#21 = VERTEX_POINT('V1', #11);
#22 = VERTEX_POINT('V2', #12);
#23 = VERTEX_POINT('V3', #13);
#24 = VERTEX_POINT('V4', #14);
#25 = VERTEX_POINT('V5', #15);
#26 = VERTEX_POINT('V6', #16);
#27 = VERTEX_POINT('V7', #17);

/* Directions & Unit Vectors */
#30 = DIRECTION('+X', (1.0, 0.0, 0.0));
#31 = DIRECTION('+Y', (0.0, 1.0, 0.0));
#32 = DIRECTION('+Z', (0.0, 0.0, 1.0));
#33 = DIRECTION('-X', (-1.0, 0.0, 0.0));
#34 = DIRECTION('-Y', (0.0, -1.0, 0.0));
#35 = DIRECTION('-Z', (0.0, 0.0, -1.0));

#40 = VECTOR('VX+', #30, 1.0);
#41 = VECTOR('VY+', #31, 1.0);
#42 = VECTOR('VZ+', #32, 1.0);
#43 = VECTOR('VX-', #33, 1.0);
#44 = VECTOR('VY-', #34, 1.0);

/* 12 Lines */
#50 = LINE('L0', #10, #40);
#51 = LINE('L1', #11, #41);
#52 = LINE('L2', #12, #43);
#53 = LINE('L3', #13, #44);
#54 = LINE('L4', #14, #40);
#55 = LINE('L5', #15, #41);
#56 = LINE('L6', #16, #43);
#57 = LINE('L7', #17, #44);
#58 = LINE('L8', #10, #42);
#59 = LINE('L9', #11, #42);
#60 = LINE('L10', #12, #42);
#61 = LINE('L11', #13, #42);

/* 12 Edge Curves */
#100 = EDGE_CURVE('E0', #20, #21, #50, .T.);
#101 = EDGE_CURVE('E1', #21, #22, #51, .T.);
#102 = EDGE_CURVE('E2', #22, #23, #52, .T.);
#103 = EDGE_CURVE('E3', #23, #20, #53, .T.);
#104 = EDGE_CURVE('E4', #24, #25, #54, .T.);
#105 = EDGE_CURVE('E5', #25, #26, #55, .T.);
#106 = EDGE_CURVE('E6', #26, #27, #56, .T.);
#107 = EDGE_CURVE('E7', #27, #24, #57, .T.);
#108 = EDGE_CURVE('E8', #20, #24, #58, .T.);
#109 = EDGE_CURVE('E9', #21, #25, #59, .T.);
#110 = EDGE_CURVE('E10', #22, #26, #60, .T.);
#111 = EDGE_CURVE('E11', #23, #27, #61, .T.);

/* 6 Planes */
#120 = AXIS2_PLACEMENT_3D('PlBot', #10, #35, #30);
#121 = PLANE('PBot', #120);
#122 = AXIS2_PLACEMENT_3D('PlTop', #14, #32, #30);
#123 = PLANE('PTop', #122);
#124 = AXIS2_PLACEMENT_3D('PlFront', #10, #34, #30);
#125 = PLANE('PFront', #124);
#126 = AXIS2_PLACEMENT_3D('PlBack', #12, #31, #33);
#127 = PLANE('PBack', #126);
#128 = AXIS2_PLACEMENT_3D('PlRight', #11, #30, #31);
#129 = PLANE('PRight', #128);
#130 = AXIS2_PLACEMENT_3D('PlLeft', #13, #33, #34);
#131 = PLANE('PLeft', #130);

/* Face 1: Bottom (Z=0) */
#140 = ORIENTED_EDGE('', *, *, #103, .F.);
#141 = ORIENTED_EDGE('', *, *, #102, .F.);
#142 = ORIENTED_EDGE('', *, *, #101, .F.);
#143 = ORIENTED_EDGE('', *, *, #100, .F.);
#144 = EDGE_LOOP('', (#140, #141, #142, #143));
#145 = FACE_OUTER_BOUND('', #144, .T.);
#146 = ADVANCED_FACE('Bottom', (#145), #121, .T.);

/* Face 2: Top (Z=30) */
#150 = ORIENTED_EDGE('', *, *, #104, .T.);
#151 = ORIENTED_EDGE('', *, *, #105, .T.);
#152 = ORIENTED_EDGE('', *, *, #106, .T.);
#153 = ORIENTED_EDGE('', *, *, #107, .T.);
#154 = EDGE_LOOP('', (#150, #151, #152, #153));
#155 = FACE_OUTER_BOUND('', #154, .T.);
#156 = ADVANCED_FACE('Top', (#155), #123, .T.);

/* Face 3: Front (Y=0) */
#160 = ORIENTED_EDGE('', *, *, #100, .T.);
#161 = ORIENTED_EDGE('', *, *, #109, .T.);
#162 = ORIENTED_EDGE('', *, *, #104, .F.);
#163 = ORIENTED_EDGE('', *, *, #108, .F.);
#164 = EDGE_LOOP('', (#160, #161, #162, #163));
#165 = FACE_OUTER_BOUND('', #164, .T.);
#166 = ADVANCED_FACE('Front', (#165), #125, .T.);

/* Face 4: Back (Y=50) */
#170 = ORIENTED_EDGE('', *, *, #102, .T.);
#171 = ORIENTED_EDGE('', *, *, #111, .T.);
#172 = ORIENTED_EDGE('', *, *, #106, .F.);
#173 = ORIENTED_EDGE('', *, *, #110, .F.);
#174 = EDGE_LOOP('', (#170, #171, #172, #173));
#175 = FACE_OUTER_BOUND('', #174, .T.);
#176 = ADVANCED_FACE('Back', (#175), #127, .T.);

/* Face 5: Right (X=80) */
#180 = ORIENTED_EDGE('', *, *, #101, .T.);
#181 = ORIENTED_EDGE('', *, *, #110, .T.);
#182 = ORIENTED_EDGE('', *, *, #105, .F.);
#183 = ORIENTED_EDGE('', *, *, #109, .F.);
#184 = EDGE_LOOP('', (#180, #181, #182, #183));
#185 = FACE_OUTER_BOUND('', #184, .T.);
#186 = ADVANCED_FACE('Right', (#185), #129, .T.);

/* Face 6: Left (X=0) */
#190 = ORIENTED_EDGE('', *, *, #103, .T.);
#191 = ORIENTED_EDGE('', *, *, #108, .T.);
#192 = ORIENTED_EDGE('', *, *, #107, .F.);
#193 = ORIENTED_EDGE('', *, *, #111, .F.);
#194 = EDGE_LOOP('', (#190, #191, #192, #193));
#195 = FACE_OUTER_BOUND('', #194, .T.);
#196 = ADVANCED_FACE('Left', (#195), #131, .T.);

#300 = CLOSED_SHELL('BlockShell', (#146, #156, #166, #176, #186, #196));
ENDSEC;
END-ISO-10303-21;
`;

const SAMPLE_CYLINDER_AP214 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('STEP AP214 Cylindrical Bearing Hub Sample'),'2;1');
FILE_NAME('bearing_hub_ap214.step','2026-12-18T11:00:00',('CAD Demo'),('STEP Viewer'),'Rust-WASM-Sample','STEP-Viewer','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = APPLICATION_CONTEXT('automotive design');
#2 = MANIFOLD_SOLID_BREP('BearingHub', #200);

/* Centers and Seam Points (Radius=25mm, Height=40mm) */
#10 = CARTESIAN_POINT('OriginBot', (0.0, 0.0, 0.0));
#11 = CARTESIAN_POINT('OriginTop', (0.0, 0.0, 40.0));
#12 = CARTESIAN_POINT('BotPosX', (25.0, 0.0, 0.0));
#13 = CARTESIAN_POINT('BotNegX', (-25.0, 0.0, 0.0));
#14 = CARTESIAN_POINT('TopPosX', (25.0, 0.0, 40.0));
#15 = CARTESIAN_POINT('TopNegX', (-25.0, 0.0, 40.0));

#20 = VERTEX_POINT('VBotPosX', #12);
#21 = VERTEX_POINT('VBotNegX', #13);
#22 = VERTEX_POINT('VTopPosX', #14);
#23 = VERTEX_POINT('VTopNegX', #15);

#30 = DIRECTION('+X', (1.0, 0.0, 0.0));
#31 = DIRECTION('+Z', (0.0, 0.0, 1.0));
#32 = DIRECTION('-Z', (0.0, 0.0, -1.0));
#33 = VECTOR('VZ+', #31, 1.0);

/* Placements */
#40 = AXIS2_PLACEMENT_3D('AxisBot', #10, #31, #30);
#41 = AXIS2_PLACEMENT_3D('AxisTop', #11, #31, #30);
#42 = AXIS2_PLACEMENT_3D('AxisBotPlane', #10, #32, #30);

/* Surfaces */
#50 = PLANE('PlaneBot', #42);
#51 = PLANE('PlaneTop', #41);
#52 = CYLINDRICAL_SURFACE('CylSurface', #40, 25.0);

/* Curves */
#60 = CIRCLE('CircleBot', #40, 25.0);
#61 = CIRCLE('CircleTop', #41, 25.0);
#62 = LINE('SeamPosX', #12, #33);
#63 = LINE('SeamNegX', #13, #33);

/* Edge Curves */
#70 = EDGE_CURVE('BotArc1', #20, #21, #60, .T.);
#71 = EDGE_CURVE('BotArc2', #21, #20, #60, .T.);
#72 = EDGE_CURVE('TopArc1', #22, #23, #61, .T.);
#73 = EDGE_CURVE('TopArc2', #23, #22, #61, .T.);
#74 = EDGE_CURVE('EdgeSeamPosX', #20, #22, #62, .T.);
#75 = EDGE_CURVE('EdgeSeamNegX', #21, #23, #63, .T.);

/* Face 1: Bottom Disk */
#100 = ORIENTED_EDGE('', *, *, #71, .F.);
#101 = ORIENTED_EDGE('', *, *, #70, .F.);
#102 = EDGE_LOOP('', (#100, #101));
#103 = FACE_OUTER_BOUND('', #102, .T.);
#104 = ADVANCED_FACE('BottomDisk', (#103), #50, .T.);

/* Face 2: Top Disk */
#110 = ORIENTED_EDGE('', *, *, #72, .T.);
#111 = ORIENTED_EDGE('', *, *, #73, .T.);
#112 = EDGE_LOOP('', (#110, #111));
#113 = FACE_OUTER_BOUND('', #112, .T.);
#114 = ADVANCED_FACE('TopDisk', (#113), #51, .T.);

/* Face 3: Cylinder Half +Y */
#120 = ORIENTED_EDGE('', *, *, #70, .T.);
#121 = ORIENTED_EDGE('', *, *, #75, .T.);
#122 = ORIENTED_EDGE('', *, *, #72, .F.);
#123 = ORIENTED_EDGE('', *, *, #74, .F.);
#124 = EDGE_LOOP('', (#120, #121, #122, #123));
#125 = FACE_OUTER_BOUND('', #124, .T.);
#126 = ADVANCED_FACE('CylHalf1', (#125), #52, .T.);

/* Face 4: Cylinder Half -Y */
#130 = ORIENTED_EDGE('', *, *, #71, .T.);
#131 = ORIENTED_EDGE('', *, *, #74, .T.);
#132 = ORIENTED_EDGE('', *, *, #73, .F.);
#133 = ORIENTED_EDGE('', *, *, #75, .F.);
#134 = EDGE_LOOP('', (#130, #131, #132, #133));
#135 = FACE_OUTER_BOUND('', #134, .T.);
#136 = ADVANCED_FACE('CylHalf2', (#135), #52, .T.);

#200 = CLOSED_SHELL('HubShell', (#104, #114, #126, #136));
ENDSEC;
END-ISO-10303-21;
`;

export const SAMPLE_STEPS: SampleStep[] = [
  {
    id: 'cylinder-ap214',
    label: 'Bearing Hub (AP214 ทรงกระบอก)',
    fileName: 'bearing_hub_ap214.step',
    content: SAMPLE_CYLINDER_AP214,
  },
  {
    id: 'block-ap214',
    label: 'Mounting Block (AP214 กล่อง)',
    fileName: 'mounting_block_ap214.step',
    content: SAMPLE_BLOCK_AP214,
  },
];
