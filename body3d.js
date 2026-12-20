(function () {
  const DEFAULTS = {
    heightCm: 175,
    neck: 39,
    chest: 104,
    waist: 94,
    belly: 100,
    hips: 104,
    arm_l: 35,
    arm_r: 35,
    thigh_l: 60,
    thigh_r: 60
  };

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smin(a, b, k) {
    if (k <= 0) return a < b ? a : b;
    const h = clamp(0.5 + (0.5 * (b - a)) / k, 0.0, 1.0);
    return b + (a - b) * h - k * h * (1.0 - h);
  }

  function sdEllipsoid(px, py, pz, cx, cy, cz, rx, ry, rz) {
    const x = px - cx;
    const y = py - cy;
    const z = pz - cz;
    const k0 = Math.hypot(x / rx, y / ry, z / rz);
    if (k0 < 1e-6) return -Math.min(rx, ry, rz);
    const k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
    return (k0 * (k0 - 1.0)) / Math.max(k1, 1e-6);
  }

  // Tapered capsule between A(ax,ay,az,ra) and B(bx,by,bz,rb)
  function sdRoundCone(px, py, pz, ax, ay, az, bx, by, bz, r1, r2) {
    const bax = bx - ax;
    const bay = by - ay;
    const baz = bz - az;
    const l2 = bax * bax + bay * bay + baz * baz;
    if (l2 < 1e-10) {
      return Math.hypot(px - ax, py - ay, pz - az) - Math.max(r1, r2);
    }
    const rr = r1 - r2;
    const a2 = l2 - rr * rr;
    const il2 = 1.0 / l2;

    const pax = px - ax;
    const pay = py - ay;
    const paz = pz - az;

    const y = pax * bax + pay * bay + paz * baz;
    const z = y - l2;

    const xX = pax * l2 - bax * y;
    const xY = pay * l2 - bay * y;
    const xZ = paz * l2 - baz * y;
    const x2 = xX * xX + xY * xY + xZ * xZ;
    const y2 = y * y * l2;
    const z2 = z * z * l2;

    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(z) * a2 * z2 > k) {
      return Math.sqrt(x2 + z2) * il2 - r2;
    }
    if (Math.sign(y) * a2 * y2 < k) {
      return Math.sqrt(x2 + y2) * il2 - r1;
    }
    return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
  }

  // Slightly flattened elliptical capsule (scales local X/Z independently before distance)
  function sdEllipticLimb(px, py, pz, ax, ay, az, bx, by, bz, r1, r2, sx, sz) {
    const t = clamp(
      ((px - ax) * (bx - ax) + (py - ay) * (by - ay) + (pz - az) * (bz - az)) /
        Math.max(1e-8, (bx - ax) * (bx - ax) + (by - ay) * (by - ay) + (bz - az) * (bz - az)),
      0,
      1
    );
    const cx = ax + (bx - ax) * t;
    const cy = ay + (by - ay) * t;
    const cz = az + (bz - az) * t;
    const dx = (px - cx) / sx;
    const dy = py - cy;
    const dz = (pz - cz) / sz;
    const r = lerp(r1, r2, t);
    const d = Math.hypot(dx, dy, dz) - r;
    return d * Math.min(sx, sz);
  }

  function normalizeMeasurements(input) {
    const src = input || {};
    const h = clamp(Number(src.heightCm) || DEFAULTS.heightCm, 120, 230);
    const scale = h / 175;
    const pick = (key, fallbackCm, min, max) => {
      const val = Number(src[key]);
      if (Number.isFinite(val) && val > 0) return clamp(val, min, max);
      return clamp(fallbackCm * scale, min, max);
    };
    const armFallback = Number(src.arm_l) > 0
      ? Number(src.arm_l)
      : (Number(src.arm_r) > 0 ? Number(src.arm_r) : 34);
    const thighFallback = Number(src.thigh_l) > 0
      ? Number(src.thigh_l)
      : (Number(src.thigh_r) > 0 ? Number(src.thigh_r) : 58);

    const waist = pick('waist', 88, 45, 210);
    const belly = Number(src.belly) > 0 ? clamp(Number(src.belly), 45, 220) : Math.max(waist, 90 * scale);
    return {
      heightCm: h,
      neck: pick('neck', 38, 22, 70),
      chest: pick('chest', 100, 55, 200),
      waist,
      belly,
      hips: pick('hips', 100, 55, 210),
      arm_l: pick('arm_l', armFallback, 15, 75),
      arm_r: pick('arm_r', armFallback, 15, 75),
      thigh_l: pick('thigh_l', thighFallback, 28, 120),
      thigh_r: pick('thigh_r', thighFallback, 28, 120)
    };
  }

  // Exact horizontal perimeter contour via radial raymarch + bisection on SDF = 0
  function sampleSliceRing(sdfFn, yM, cx, cz, segs, maxRadM) {
    const pts = new Array(segs);
    const maxR = maxRadM || 0.45;
    const coarseSteps = 44;
    const stepR = maxR / coarseSteps;

    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const dx = Math.sin(a);
      const dz = Math.cos(a);

      // Start from center (if inside) or march outward until inside then exit
      let lo = 0;
      let hi = maxR;
      let insideFound = sdfFn(cx, yM, cz) < 0;
      if (insideFound) {
        for (let s = 1; s <= coarseSteps; s += 1) {
          const r = s * stepR;
          if (sdfFn(cx + dx * r, yM, cz + dz * r) >= 0) {
            lo = (s - 1) * stepR;
            hi = r;
            break;
          }
        }
      } else {
        // March from far side inward to find surface if center slightly offset
        let hit = false;
        for (let s = coarseSteps - 1; s >= 0; s -= 1) {
          const r = s * stepR;
          if (sdfFn(cx + dx * r, yM, cz + dz * r) < 0) {
            lo = r;
            hi = (s + 1) * stepR;
            hit = true;
            break;
          }
        }
        if (!hit) {
          pts[i] = { x: cx, z: cz };
          continue;
        }
      }

      // 8 bisection steps -> precision < 0.04 mm
      for (let b = 0; b < 8; b += 1) {
        const mid = 0.5 * (lo + hi);
        if (sdfFn(cx + dx * mid, yM, cz + dz * mid) < 0) lo = mid;
        else hi = mid;
      }
      const rFinal = 0.5 * (lo + hi);
      pts[i] = { x: cx + dx * rFinal, z: cz + dz * rFinal };
    }
    return pts;
  }

  function ringPerimeterCm(pts) {
    let sum = 0;
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      sum += Math.hypot(b.x - a.x, b.z - a.z);
    }
    return sum * 100.0;
  }

  function buildBodySDFParams(meas, mult) {
    const H = meas.heightCm * 0.01; // meters
    const s = H / 1.75;
    const rOf = (cm) => (cm * 0.01) / (2 * Math.PI);

    const kNeck = mult.neck;
    const kChest = mult.chest;
    const kWaist = mult.waist;
    const kBelly = mult.belly;
    const kHips = mult.hips;
    const kArmL = mult.arm_l;
    const kArmR = mult.arm_r;
    const kThighL = mult.thigh_l;
    const kThighR = mult.thigh_r;

    const rNeck = rOf(meas.neck) * kNeck;
    const rChest = rOf(meas.chest) * kChest;
    const rWaist = rOf(meas.waist) * kWaist;
    const rBelly = rOf(meas.belly) * kBelly;
    const rHips = rOf(meas.hips) * kHips;
    const rArmL = rOf(meas.arm_l) * kArmL;
    const rArmR = rOf(meas.arm_r) * kArmR;
    const rThighL = rOf(meas.thigh_l) * kThighL;
    const rThighR = rOf(meas.thigh_r) * kThighR;

    // Lean baseline belly ~ 0.465 * heightCm (~81 cm at 175 cm)
    const leanBellyCm = 0.465 * meas.heightCm;
    const bellyExcessM = Math.max(0, meas.belly - leanBellyCm) * 0.01;
    // Convert circumference excess into equivalent radius excess (divide by 2π!)
    const bellyExcessR = bellyExcessM / (2 * Math.PI);

    // Natural adult male biacromial shoulder half-width (~22.8 cm at 175 cm)
    const shHalfX = Math.max(0.192 * s, rChest * 1.15 + 0.025 * s, 0.200 * s + bellyExcessR * 0.35);

    // Leg horizontal spacing widens smoothly with thigh/hip girth so inner thighs stay separated
    const maxThighR = Math.max(rThighL, rThighR);
    const hipX = Math.max(0.088 * s, maxThighR * 1.06 + 0.014 * s);
    const ankleX = Math.max(0.082 * s, hipX * 0.88);

    // Safe torso flank half-width for arm abduction clearance (so arms NEVER fuse to belly/hips)
    const torsoMaxHalfX = Math.max(
      rChest * 1.24,
      rWaist * 1.22,
      rBelly * 1.20 + bellyExcessR * 0.45,
      rHips * 1.22
    );

    // Shoulder joint & relaxed arm path (fingertips hang around mid-thigh ~0.38 H!)
    const armGapBase = Math.max(shHalfX + 0.014 * s, torsoMaxHalfX + Math.max(rArmL, rArmR) + 0.026 * s);
    const elbowX = armGapBase + 0.018 * s;
    const wristX = elbowX + 0.020 * s;
    const handX = wristX + 0.008 * s;

    return {
      H, s,
      rNeck, rChest, rWaist, rBelly, rHips,
      rArmL, rArmR, rThighL, rThighR,
      bellyExcessM,
      bellyExcessR,
      shHalfX,
      hipX,
      ankleX,
      torsoMaxHalfX,
      elbowX,
      wristX,
      handX,
      // Key anatomical measurement heights (meters)
      yHips: 0.498 * H,
      yBelly: 0.568 * H,
      yWaist: 0.642 * H,
      yChest: 0.736 * H,
      yNeck: 0.858 * H,
      yArmMeas: 0.695 * H,
      yThighMeas: 0.422 * H
    };
  }

  function createBodySDF(p, opts) {
    const includeArms = !opts || opts.includeArms !== false;
    const includeLegs = !opts || opts.includeLegs !== false;
    const H = p.H;
    const s = p.s;

    // Anatomical torso cross-section radii
    const chestRx = p.rChest * 1.22;
    const chestRz = p.rChest * 0.80;
    const waistRx = p.rWaist * 1.20;
    const waistRz = p.rWaist * 0.79;
    const hipRx = p.rHips * 1.18;
    const hipRz = p.rHips * 0.81;

    // Natural anterior belly dome (broad ellipsoid extending smoothly forward + flanks)
    const bellyRx = Math.max(waistRx * 0.94, p.rBelly * 1.15);
    const bellyRz = Math.max(waistRz * 0.94, p.rBelly * 0.86);
    const bellyCenterZ = 0.006 * s + p.bellyExcessR * 0.95;

    // Lower torso bounds for arm blending separation
    const rArmMax = Math.max(p.rArmL, p.rArmR);
    const chestHalfZ = Math.max(chestRz, waistRz * 0.9);
    const shoulderY = 0.798 * H;

    // Precompute head/neck/ear params
    const neckZ = -0.006 * s;
    const headBaseZ = 0.004 * s;
    const headCy = 0.934 * H;
    const earX = 0.072 * s;
    const earCy = 0.927 * H;

    // Precompute calf radii
    const calfRL = clamp(p.rThighL * 0.60, 0.044 * s, 0.088 * s);
    const calfRR = clamp(p.rThighR * 0.60, 0.044 * s, 0.088 * s);
    const kneeRL = clamp(p.rThighL * 0.61, 0.045 * s, 0.085 * s);
    const kneeRR = clamp(p.rThighR * 0.61, 0.045 * s, 0.085 * s);
    const ankleR = 0.036 * s;

    // Forearm / wrist / elbow
    const elRL = clamp(p.rArmL * 0.78, 0.031 * s, 0.060 * s);
    const elRR = clamp(p.rArmR * 0.78, 0.031 * s, 0.060 * s);
    const foreRL = clamp(p.rArmL * 0.82, 0.032 * s, 0.065 * s);
    const foreRR = clamp(p.rArmR * 0.82, 0.032 * s, 0.065 * s);
    const wristR = 0.024 * s;

    // Glute lobe anchor (softly blended with large k into lumbar + hamstrings)
    const gluteRx = hipRx * 0.56;
    const gluteRy = 0.072 * s;
    const gluteRz = hipRz * 0.64;
    const gluteZ = -0.026 * s - hipRz * 0.28;
    const gluteY = 0.494 * H;
    const gluteX = hipRx * 0.44;

    return function sdf(x, y, z) {
      // Early vertical/radial bounding shortcut for super fast Surface Nets culling
      const ax = Math.abs(x);
      if (y < -0.04 || y > H + 0.05 || ax > p.handX + 0.14 || Math.abs(z) > bellyRz + Math.abs(bellyCenterZ) + 0.20) {
        return Math.hypot(
          Math.max(0, ax - (p.handX + 0.08)),
          Math.max(0, Math.max(-y, y - H)),
          Math.max(0, Math.abs(z) - (bellyRz + 0.12))
        ) + 0.03;
      }

      // ===== 1. TORSO CORE (seamless lumbar-ribcage-chest-waist-belly-pelvis) =====
      // Thoracic ribcage
      const dRibs = sdEllipsoid(x, y, z, 0, 0.718 * H, -0.004 * s, chestRx, 0.098 * H, chestRz);
      // Natural slightly higher chest/pec pads
      const dPecL = sdEllipsoid(x, y, z, 0.074 * s, 0.738 * H, chestRz * 0.52, chestRx * 0.46, 0.056 * s, chestRz * 0.48);
      const dPecR = sdEllipsoid(x, y, z, -0.074 * s, 0.738 * H, chestRz * 0.52, chestRx * 0.46, 0.056 * s, chestRz * 0.48);
      let dChest = smin(dRibs, Math.min(dPecL, dPecR), 0.035 * s);

      // Upper back scapular fullness & natural shoulder shelf
      const dUpperBack = sdEllipsoid(x, y, z, 0, 0.752 * H, -0.022 * s, p.shHalfX * 0.86, 0.068 * s, chestHalfZ * 0.74);
      dChest = smin(dChest, dUpperBack, 0.042 * s);

      // Waist core (links ribcage smoothly to pelvis)
      const dWaist = sdEllipsoid(x, y, z, 0, 0.642 * H, -0.006 * s, waistRx, 0.082 * H, waistRz);

      // Broad anatomical abdomen / belly dome
      const dBelly = sdEllipsoid(
        x, y, z,
        0, 0.568 * H, bellyCenterZ,
        bellyRx, 0.095 * H + p.bellyExcessR * 0.55, bellyRz
      );

      // Soft lower abdomen apron blend (prevents any sharp crease under 120–140 cm belly)
      const dLowerBelly = sdEllipsoid(
        x, y, z,
        0, 0.520 * H, bellyCenterZ * 0.48 + 0.005 * s,
        Math.max(hipRx * 0.88, bellyRx * 0.84),
        0.056 * H,
        Math.max(hipRz * 0.88, bellyRz * 0.72)
      );

      // Pelvis / hips core
      const dPelvis = sdEllipsoid(x, y, z, 0, 0.502 * H, -0.010 * s, hipRx, 0.068 * H, hipRz);

      // Smooth rounded posterior glutes (broad smin -> ZERO tail bump!)
      const dGluteL = sdEllipsoid(x, y, z, gluteX, gluteY, gluteZ, gluteRx, gluteRy, gluteRz);
      const dGluteR = sdEllipsoid(x, y, z, -gluteX, gluteY, gluteZ, gluteRx, gluteRy, gluteRz);
      const dGlutes = smin(dGluteL, dGluteR, 0.018 * s);

      // Blend torso smoothly from chest -> waist -> belly -> pelvis -> glutes
      let dTorso = smin(dChest, dWaist, 0.055 * s);
      dTorso = smin(dTorso, dBelly, 0.055 * s);
      dTorso = smin(dTorso, dLowerBelly, 0.045 * s);
      dTorso = smin(dTorso, dPelvis, 0.048 * s);
      dTorso = smin(dTorso, dGlutes, 0.052 * s);

      // Subtle trapezius slope leading into neck (stays cleanly below mid-neck)
      const dTrap = sdRoundCone(
        x, y, z,
        0, 0.782 * H, -0.014 * s,
        0, 0.818 * H, -0.006 * s,
        p.shHalfX * 0.70, p.rNeck * 1.05
      );
      dTorso = smin(dTorso, dTrap, 0.026 * s);

      // Clavicle/shoulder girdle capsule connecting both deltoids across upper chest
      const dShoulders = sdRoundCone(
        x, y, z,
        -p.shHalfX * 0.90, shoulderY, -0.010 * s,
        p.shHalfX * 0.90, shoulderY, -0.010 * s,
        0.044 * s, 0.044 * s
      );
      dTorso = smin(dTorso, dShoulders, 0.038 * s);

      // ===== 2. NECK & SCULPTED HEAD (realistic ~7.75 heads tall) =====
      const dNeck = sdRoundCone(
        x, y, z,
        0, 0.822 * H, neckZ,
        0, 0.892 * H, headBaseZ,
        p.rNeck * 0.96, p.rNeck * 0.90
      );
      const dCranium = sdEllipsoid(x, y, z, 0, headCy + 0.008 * H, headBaseZ - 0.006 * s, 0.075 * s, 0.088 * s, 0.094 * s);
      const dJaw = sdEllipsoid(x, y, z, 0, headCy - 0.042 * s, headBaseZ + 0.020 * s, 0.056 * s, 0.044 * s, 0.066 * s);
      const dNose = sdRoundCone(
        x, y, z,
        0, headCy + 0.002 * s, headBaseZ + 0.080 * s,
        0, headCy - 0.024 * s, headBaseZ + 0.092 * s,
        0.011 * s, 0.014 * s
      );
      const dEars = Math.min(
        sdEllipsoid(x, y, z, earX, earCy, headBaseZ - 0.008 * s, 0.012 * s, 0.026 * s, 0.018 * s),
        sdEllipsoid(x, y, z, -earX, earCy, headBaseZ - 0.008 * s, 0.012 * s, 0.026 * s, 0.018 * s)
      );
      let dHead = smin(dCranium, dJaw, 0.026 * s);
      dHead = smin(dHead, dNose, 0.012 * s);
      dHead = smin(dHead, dEars, 0.008 * s);

      let dBody = smin(dTorso, dNeck, 0.018 * s);
      dBody = smin(dBody, dHead, 0.012 * s);

      if (!includeLegs && !includeArms) return dBody;

      // ===== 3. LEGS & FEET (clean inner-thigh separation below crotch!) =====
      const buildLeg = (side, rThigh, rKnee, rCalf) => {
        const hx = side * p.hipX;
        const kx = side * lerp(p.hipX, p.ankleX, 0.55);
        const axPos = side * p.ankleX;

        const dThigh = sdRoundCone(
          x, y, z,
          hx * 0.94, 0.505 * H, -0.006 * s,
          kx, 0.282 * H, 0.002 * s,
          rThigh * 1.03, rKnee
        );
        const dShin = sdRoundCone(
          x, y, z,
          kx, 0.282 * H, 0.002 * s,
          axPos, 0.056 * H, -0.008 * s,
          rKnee * 0.98, ankleR
        );
        // Sculpted posterior calf muscle (gastrocnemius)
        const dCalf = sdEllipsoid(
          x, y, z,
          lerp(kx, axPos, 0.34), 0.198 * H, -0.028 * s,
          rCalf * 0.86, 0.088 * H, rCalf * 0.96
        );
        // Foot: heel + instep arch + forefoot flat on y = 0 (slight outward toe-out)
        const footAngle = side * 0.10;
        const toeX = axPos + Math.sin(footAngle) * 0.155 * s;
        const toeZ = 0.150 * s;
        const dFoot = sdRoundCone(
          x, y, z,
          axPos, 0.026 * s, -0.032 * s,
          toeX, 0.018 * s, toeZ,
          0.036 * s, 0.038 * s
        );
        // Flatten sole cleanly onto floor plane y = 0
        const dFootFlat = Math.max(dFoot, -y);
        const dAnkleBridge = sdRoundCone(
          x, y, z,
          axPos, 0.068 * H, -0.006 * s,
          axPos, 0.028 * s, 0.004 * s,
          ankleR, 0.035 * s
        );

        let dLeg = smin(dThigh, dShin, 0.028 * s);
        dLeg = smin(dLeg, dCalf, 0.030 * s);
        dLeg = smin(dLeg, dAnkleBridge, 0.020 * s);
        dLeg = smin(dLeg, dFootFlat, 0.018 * s);
        return dLeg;
      };

      const dLegL = buildLeg(1, p.rThighL, kneeRL, calfRL);
      const dLegR = buildLeg(-1, p.rThighR, kneeRR, calfRR);

      // Blend top of thighs into pelvis softly, keep legs cleanly separated below crotch!
      if (includeLegs) {
        const crotchBlend = smoothstep(0.455 * H, 0.510 * H, y) * 0.038 * s;
        const dLegsBoth = Math.min(dLegL, dLegR);
        dBody = smin(dBody, dLegsBoth, crotchBlend);
      }

      if (!includeArms) return dBody;

      // ===== 4. ARMS & HANDS (natural mid-thigh length, zero waist webbing!) =====
      const buildArmSocket = (side, rUpper) => {
        return sdEllipsoid(
          x, y, z,
          side * (p.shHalfX * 0.94), shoulderY - 0.012 * s, -0.008 * s,
          rUpper * 1.18, rUpper * 1.32, rUpper * 1.16
        );
      };

      const buildArmLower = (side, rUpper, rElbow, rFore) => {
        const shX = side * (p.shHalfX * 0.94);
        const elX = side * p.elbowX;
        const wrX = side * p.wristX;
        const hdX = side * p.handX;

        const dUpper = sdRoundCone(
          x, y, z,
          shX, shoulderY - 0.012 * s, -0.008 * s,
          elX, 0.620 * H, -0.012 * s,
          rUpper * 1.04, rElbow
        );
        // Subtle natural slight forward elbow bend
        const dFore = sdRoundCone(
          x, y, z,
          elX, 0.620 * H, -0.012 * s,
          wrX, 0.488 * H, 0.038 * s,
          rFore, wristR
        );
        // Sculpted relaxed flat hand/palm (hanging to ~0.388 H, mid-thigh!)
        const dHand = sdEllipticLimb(
          x, y, z,
          wrX, 0.488 * H, 0.038 * s,
          hdX, 0.392 * H, 0.056 * s,
          wristR * 0.85, 0.014 * s,
          0.58, 1.35
        );
        let dArm = smin(dUpper, dFore, 0.022 * s);
        dArm = smin(dArm, dHand, 0.016 * s);
        return dArm;
      };

      // Deltoid sockets blend seamlessly into shoulders with generous smin
      const dSockL = buildArmSocket(1, p.rArmL);
      const dSockR = buildArmSocket(-1, p.rArmR);
      dBody = smin(dBody, dSockL, 0.036 * s);
      dBody = smin(dBody, dSockR, 0.036 * s);

      // Lower arms only blend tightly near armpit (y > 0.74 H) — hard min below so belly NEVER webs to arm!
      const dArmL = buildArmLower(1, p.rArmL, elRL, foreRL);
      const dArmR = buildArmLower(-1, p.rArmR, elRR, foreRR);
      const armBlend = smoothstep(0.725 * H, 0.785 * H, y) * 0.020 * s;
      dBody = smin(dBody, dArmL, armBlend);
      dBody = smin(dBody, dArmR, armBlend);

      return dBody;
    };
  }

  // Fast 3-pass calibration so exact SDF horizontal slice perimeters match cm inputs
  function calibrateBody(rawMeasurements) {
    const meas = normalizeMeasurements(rawMeasurements);
    const mult = {
      neck: 1.0,
      chest: 1.0,
      waist: 1.0,
      belly: 1.0,
      hips: 1.0,
      arm_l: 1.0,
      arm_r: 1.0,
      thigh_l: 1.0,
      thigh_r: 1.0
    };

    let p = buildBodySDFParams(meas, mult);
    let sdf = createBodySDF(p);
    let torsoSdf = createBodySDF(p, { includeArms: false, includeLegs: false });

    for (let pass = 0; pass < 4; pass += 1) {
      p = buildBodySDFParams(meas, mult);
      sdf = createBodySDF(p);
      torsoSdf = createBodySDF(p, { includeArms: false, includeLegs: false });

      const torsoChecks = [
        ['hips', p.yHips, 0, -0.010 * p.s, 0.42],
        ['belly', p.yBelly, 0, Math.max(0, p.bellyExcessR * 0.65), 0.48],
        ['waist', p.yWaist, 0, 0, 0.44],
        ['chest', p.yChest, 0, 0, 0.44],
        ['neck', 0.868 * p.H, 0, 0, 0.22]
      ];

      for (const [key, yM, cx, cz, maxR] of torsoChecks) {
        const ring = sampleSliceRing(torsoSdf, yM, cx, cz, 48, maxR);
        const perimCm = ringPerimeterCm(ring);
        if (perimCm > 5) {
          const ratio = clamp(meas[key] / perimCm, 0.58, 1.42);
          // Damped update avoids oscillation between coupled belly/waist/chest
          mult[key] *= lerp(1.0, ratio, 0.82);
        }
      }

      // Calibrate thigh & arm perimeters at their local axes
      const thighChecks = [
        ['thigh_l', 1, p.yThighMeas],
        ['thigh_r', -1, p.yThighMeas]
      ];
      for (const [key, side, yM] of thighChecks) {
        const cx = side * lerp(p.hipX, p.ankleX, 0.16);
        const ring = sampleSliceRing(sdf, yM, cx, 0, 32, 0.24);
        const perimCm = ringPerimeterCm(ring);
        if (perimCm > 5) {
          mult[key] *= lerp(1.0, clamp(meas[key] / perimCm, 0.72, 1.38), 0.82);
        }
      }

      const armChecks = [
        ['arm_l', 1, p.yArmMeas],
        ['arm_r', -1, p.yArmMeas]
      ];
      for (const [key, side, yM] of armChecks) {
        const tArm = clamp((0.798 * p.H - yM) / (0.798 * p.H - 0.620 * p.H), 0, 1);
        const cx = side * lerp(p.shHalfX * 0.94, p.elbowX, tArm);
        const ring = sampleSliceRing(sdf, yM, cx, -0.01 * p.s, 28, 0.18);
        const perimCm = ringPerimeterCm(ring);
        if (perimCm > 5) {
          mult[key] *= lerp(1.0, clamp(meas[key] / perimCm, 0.72, 1.38), 0.82);
        }
      }
    }

    p = buildBodySDFParams(meas, mult);
    sdf = createBodySDF(p);
    torsoSdf = createBodySDF(p, { includeArms: false, includeLegs: false });
    return { meas, p, sdf, torsoSdf };
  }

  function evalGradient(sdf, x, y, z, eps) {
    const e = eps || 0.0028;
    const gx = sdf(x + e, y, z) - sdf(x - e, y, z);
    const gy = sdf(x, y + e, z) - sdf(x, y - e, z);
    const gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const len = Math.hypot(gx, gy, gz) || 1.0;
    return [gx / len, gy / len, gz / len];
  }

  // Sparse 4x4x4 Block-Culled Surface Nets Isosurface Extractor
  function extractSurfaceNets(sdf, bounds, voxelSize) {
    const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
    const vs = voxelSize;
    const nx = Math.ceil((maxX - minX) / vs) + 1;
    const ny = Math.ceil((maxY - minY) / vs) + 1;
    const nz = Math.ceil((maxZ - minZ) / vs) + 1;
    const blockSize = 4;
    const blockDiag = Math.sqrt(3) * blockSize * vs * 0.5 + vs * 1.8;

    // Sparse corner cache stored per block in Int32/Float32? Simple flat Float32Array
    // initialized to +999 only for active blocks keeps memory tiny and lookups O(1)!
    const totalGrid = nx * ny * nz;
    const field = new Float32Array(totalGrid);
    field.fill(999.0);

    const cellIdx = (ix, iy, iz) => ix + nx * (iy + ny * iz);
    const vertMap = new Int32Array(totalGrid);
    vertMap.fill(-1);

    const activeBlocks = [];
    for (let bz = 0; bz < nz - 1; bz += blockSize) {
      for (let by = 0; by < ny - 1; by += blockSize) {
        for (let bx = 0; bx < nx - 1; bx += blockSize) {
          const cx = minX + (bx + blockSize * 0.5) * vs;
          const cy = minY + (by + blockSize * 0.5) * vs;
          const cz = minZ + (bz + blockSize * 0.5) * vs;
          const dCenter = sdf(cx, cy, cz);
          if (Math.abs(dCenter) <= blockDiag) {
            activeBlocks.push([bx, by, bz]);
            const xEnd = Math.min(nx, bx + blockSize + 1);
            const yEnd = Math.min(ny, by + blockSize + 1);
            const zEnd = Math.min(nz, bz + blockSize + 1);
            for (let z = bz; z < zEnd; z += 1) {
              const pz = minZ + z * vs;
              for (let y = by; y < yEnd; y += 1) {
                const py = minY + y * vs;
                let idx = cellIdx(bx, y, z);
                for (let x = bx; x < xEnd; x += 1) {
                  if (field[idx] === 999.0) {
                    field[idx] = sdf(minX + x * vs, py, pz);
                  }
                  idx += 1;
                }
              }
            }
          }
        }
      }
    }

    const cubeEdges = [
      [0, 1], [1, 3], [3, 2], [2, 0],
      [4, 5], [5, 7], [7, 6], [6, 4],
      [0, 4], [1, 5], [2, 6], [3, 7]
    ];
    const cornerOff = [
      [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
      [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]
    ];

    const positions = [];
    const cornerVals = new Float32Array(8);

    // Step 1: Create 1 vertex per surface-crossing cell at mean of edge zero-crossings
    for (let b = 0; b < activeBlocks.length; b += 1) {
      const [bx, by, bz] = activeBlocks[b];
      const xEnd = Math.min(nx - 1, bx + blockSize);
      const yEnd = Math.min(ny - 1, by + blockSize);
      const zEnd = Math.min(nz - 1, bz + blockSize);

      for (let z = bz; z < zEnd; z += 1) {
        for (let y = by; y < yEnd; y += 1) {
          for (let x = bx; x < xEnd; x += 1) {
            let mask = 0;
            for (let c = 0; c < 8; c += 1) {
              const o = cornerOff[c];
              const v = field[cellIdx(x + o[0], y + o[1], z + o[2])];
              cornerVals[c] = v;
              if (v < 0) mask |= 1 << c;
            }
            if (mask === 0 || mask === 255) continue;

            let sx = 0;
            let sy = 0;
            let sz = 0;
            let count = 0;
            for (let e = 0; e < 12; e += 1) {
              const c0 = cubeEdges[e][0];
              const c1 = cubeEdges[e][1];
              const v0 = cornerVals[c0];
              const v1 = cornerVals[c1];
              if ((v0 < 0) === (v1 < 0)) continue;
              const t = clamp(v0 / (v0 - v1), 0, 1);
              const o0 = cornerOff[c0];
              const o1 = cornerOff[c1];
              sx += o0[0] + (o1[0] - o0[0]) * t;
              sy += o0[1] + (o1[1] - o0[1]) * t;
              sz += o0[2] + (o1[2] - o0[2]) * t;
              count += 1;
            }

            if (count > 0) {
              const vIdx = positions.length / 3;
              vertMap[cellIdx(x, y, z)] = vIdx;
              positions.push(
                minX + (x + sx / count) * vs,
                minY + (y + sy / count) * vs,
                minZ + (z + sz / count) * vs
              );
            }
          }
        }
      }
    }

    // Step 2: Emit quads for every interior sign-changing axis edge
    const indices = [];
    const emitQuad = (v0, v1, v2, v3, flip) => {
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return;
      if (flip) {
        indices.push(v0, v2, v1, v0, v3, v2);
      } else {
        indices.push(v0, v1, v2, v0, v2, v3);
      }
    };

    for (let b = 0; b < activeBlocks.length; b += 1) {
      const [bx, by, bz] = activeBlocks[b];
      const xEnd = Math.min(nx - 1, bx + blockSize);
      const yEnd = Math.min(ny - 1, by + blockSize);
      const zEnd = Math.min(nz - 1, bz + blockSize);

      for (let z = bz; z < zEnd; z += 1) {
        for (let y = by; y < yEnd; y += 1) {
          for (let x = bx; x < xEnd; x += 1) {
            const c0 = cellIdx(x, y, z);
            const vSelf = field[c0];
            if (vSelf === 999.0) continue;

            // Edge along +X (shared by cells (x, y-1, z-1), (x, y, z-1), (x, y, z), (x, y-1, z))
            if (y > 0 && z > 0) {
              const vx = field[cellIdx(x + 1, y, z)];
              if (vx !== 999.0 && (vSelf < 0) !== (vx < 0)) {
                emitQuad(
                  vertMap[cellIdx(x, y - 1, z - 1)],
                  vertMap[cellIdx(x, y, z - 1)],
                  vertMap[cellIdx(x, y, z)],
                  vertMap[cellIdx(x, y - 1, z)],
                  vSelf < 0
                );
              }
            }
            // Edge along +Y (shared by cells (x-1, y, z-1), (x-1, y, z), (x, y, z), (x, y, z-1))
            if (x > 0 && z > 0) {
              const vy = field[cellIdx(x, y + 1, z)];
              if (vy !== 999.0 && (vSelf < 0) !== (vy < 0)) {
                emitQuad(
                  vertMap[cellIdx(x - 1, y, z - 1)],
                  vertMap[cellIdx(x - 1, y, z)],
                  vertMap[cellIdx(x, y, z)],
                  vertMap[cellIdx(x, y, z - 1)],
                  vSelf < 0
                );
              }
            }
            // Edge along +Z (shared by cells (x-1, y-1, z), (x, y-1, z), (x, y, z), (x-1, y, z))
            if (x > 0 && y > 0) {
              const vz = field[cellIdx(x, y, z + 1)];
              if (vz !== 999.0 && (vSelf < 0) !== (vz < 0)) {
                emitQuad(
                  vertMap[cellIdx(x - 1, y - 1, z)],
                  vertMap[cellIdx(x, y - 1, z)],
                  vertMap[cellIdx(x, y, z)],
                  vertMap[cellIdx(x - 1, y, z)],
                  vSelf < 0
                );
              }
            }
          }
        }
      }
    }

    const numVerts = positions.length / 3;
    const posArr = new Float32Array(positions);

    // Step 3: Build vertex adjacency for 2 gentle Laplacian smoothing passes
    const sumX = new Float32Array(numVerts);
    const sumY = new Float32Array(numVerts);
    const sumZ = new Float32Array(numVerts);
    const cnt = new Uint16Array(numVerts);

    for (let iter = 0; iter < 2; iter += 1) {
      sumX.fill(0); sumY.fill(0); sumZ.fill(0); cnt.fill(0);
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        const ax = posArr[a * 3], ay = posArr[a * 3 + 1], az = posArr[a * 3 + 2];
        const bx = posArr[b * 3], by = posArr[b * 3 + 1], bz = posArr[b * 3 + 2];
        const cx = posArr[c * 3], cy = posArr[c * 3 + 1], cz = posArr[c * 3 + 2];
        sumX[a] += bx + cx; sumY[a] += by + cy; sumZ[a] += bz + cz; cnt[a] += 2;
        sumX[b] += ax + cx; sumY[b] += ay + cy; sumZ[b] += az + cz; cnt[b] += 2;
        sumX[c] += ax + bx; sumY[c] += ay + by; sumZ[c] += az + bz; cnt[c] += 2;
      }
      const w = 0.34;
      for (let v = 0; v < numVerts; v += 1) {
        if (cnt[v] === 0) continue;
        const iv = v * 3;
        const avgX = sumX[v] / cnt[v];
        const avgY = sumY[v] / cnt[v];
        const avgZ = sumZ[v] / cnt[v];
        posArr[iv] = posArr[iv] + (avgX - posArr[iv]) * w;
        posArr[iv + 1] = posArr[iv + 1] + (avgY - posArr[iv + 1]) * w;
        posArr[iv + 2] = posArr[iv + 2] + (avgZ - posArr[iv + 2]) * w;
      }
    }

    // Step 4: 2 Newton projection iterations onto exact SDF = 0 + Analytical normals + Baked AO
    const normals = new Float32Array(numVerts * 3);
    const ao = new Float32Array(numVerts);
    for (let v = 0; v < numVerts; v += 1) {
      const iv = v * 3;
      let px = posArr[iv];
      let py = posArr[iv + 1];
      let pz = posArr[iv + 2];

      for (let np = 0; np < 2; np += 1) {
        const d = sdf(px, py, pz);
        const g = evalGradient(sdf, px, py, pz, 0.0025);
        const step = clamp(d, -vs * 0.6, vs * 0.6);
        px -= g[0] * step;
        py -= g[1] * step;
        pz -= g[2] * step;
      }

      const n = evalGradient(sdf, px, py, pz, 0.0028);
      posArr[iv] = px;
      posArr[iv + 1] = py;
      posArr[iv + 2] = pz;
      normals[iv] = n[0];
      normals[iv + 1] = n[1];
      normals[iv + 2] = n[2];

      // Subtle SDF ambient occlusion in crevices (armpits, groin, under-chin, belly fold)
      const d1 = sdf(px + n[0] * 0.032, py + n[1] * 0.032, pz + n[2] * 0.032);
      const d2 = sdf(px + n[0] * 0.075, py + n[1] * 0.075, pz + n[2] * 0.075);
      const occ1 = clamp(d1 / 0.032, 0.0, 1.0);
      const occ2 = clamp(d2 / 0.075, 0.0, 1.0);
      ao[v] = clamp(0.45 + 0.55 * (0.62 * occ1 + 0.38 * occ2), 0.38, 1.0);
    }

    // Step 5: Guarantee 100% outward-facing triangle winding against analytical normals
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      const ax = posArr[a * 3], ay = posArr[a * 3 + 1], az = posArr[a * 3 + 2];
      const e1x = posArr[b * 3] - ax, e1y = posArr[b * 3 + 1] - ay, e1z = posArr[b * 3 + 2] - az;
      const e2x = posArr[c * 3] - ax, e2y = posArr[c * 3 + 1] - ay, e2z = posArr[c * 3 + 2] - az;
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      const dot = fnx * normals[a * 3] + fny * normals[a * 3 + 1] + fnz * normals[a * 3 + 2];
      if (dot < 0) {
        const tmp = indices[i + 1];
        indices[i + 1] = indices[i + 2];
        indices[i + 2] = tmp;
      }
    }

    return {
      positions: posArr,
      normals,
      ao,
      indices: new Uint16Array(indices),
      vertexCount: numVerts,
      triangleCount: indices.length / 3
    };
  }

  function buildRibbonFromContour(pts, yM, offsetM, halfHeightM) {
    const segs = pts.length;
    let cx = 0;
    let cz = 0;
    for (const pt of pts) {
      cx += pt.x;
      cz += pt.z;
    }
    cx /= segs;
    cz /= segs;

    const positions = [];
    const normals = [];
    const ao = [];
    const indices = [];

    for (let i = 0; i < segs; i += 1) {
      const pt = pts[i];
      const dx = pt.x - cx;
      const dz = pt.z - cz;
      const len = Math.hypot(dx, dz) || 1;
      const nx = dx / len;
      const nz = dz / len;
      const ox = pt.x + nx * offsetM;
      const oz = pt.z + nz * offsetM;
      positions.push(ox, yM - halfHeightM, oz, ox, yM + halfHeightM, oz);
      normals.push(nx, 0, nz, nx, 0, nz);
      ao.push(1, 1);
    }

    for (let i = 0; i < segs; i += 1) {
      const iNext = (i + 1) % segs;
      const a = i * 2;
      const b = iNext * 2;
      const c = iNext * 2 + 1;
      const d = i * 2 + 1;
      indices.push(a, b, c, a, c, d);
    }

    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      ao: new Float32Array(ao),
      indices: new Uint16Array(indices)
    };
  }

  function buildBodyMesh(rawMeasurements, options) {
    const opts = options || {};
    const quality = opts.quality === 'fast' ? 'fast' : 'high';
    const { meas, p, sdf, torsoSdf } = calibrateBody(rawMeasurements);

    const padX = Math.max(p.handX + 0.09, p.torsoMaxHalfX + 0.14);
    const padZFront = Math.max(0.24, p.rBelly * 0.90 + p.bellyExcessR * 1.45 + 0.10);
    const padZBack = Math.max(0.20, p.rHips * 0.92 + 0.09);

    const bounds = {
      minX: -padX,
      maxX: padX,
      minY: -0.015,
      maxY: p.H + 0.035,
      minZ: -padZBack,
      maxZ: padZFront
    };

    const baseVoxel = quality === 'fast'
      ? Math.max(0.025, p.H / 70)
      : Math.max(0.0155, p.H / 114);

    let mesh = extractSurfaceNets(sdf, bounds, baseVoxel);
    // Safety fallback if extreme measurements ever exceed WebGL1 Uint16 vertex cap
    if (mesh.vertexCount >= 64000) {
      mesh = extractSurfaceNets(sdf, bounds, baseVoxel * 1.32);
    }

    // Exact surface-hugging 3D measurement ribbons (torso ribbons exclude arms so chest tape never wraps arms!)
    const bellyRing = sampleSliceRing(torsoSdf, p.yBelly, 0, Math.max(0, p.bellyExcessR * 0.65), 64, 0.50);
    const waistRing = sampleSliceRing(torsoSdf, p.yWaist, 0, 0, 56, 0.44);
    const chestRing = sampleSliceRing(torsoSdf, p.yChest, 0, 0, 56, 0.44);
    const hipsRing = sampleSliceRing(torsoSdf, p.yHips, 0, -0.010 * p.s, 56, 0.44);
    const neckRing = sampleSliceRing(torsoSdf, 0.868 * p.H, 0, 0, 40, 0.22);

    const thighLCx = lerp(p.hipX, p.ankleX, 0.16);
    const thighLRing = sampleSliceRing(sdf, p.yThighMeas, thighLCx, 0, 36, 0.24);
    const thighRRing = sampleSliceRing(sdf, p.yThighMeas, -thighLCx, 0, 36, 0.24);

    const tArm = clamp((0.798 * p.H - p.yArmMeas) / (0.798 * p.H - 0.620 * p.H), 0, 1);
    const armLCx = lerp(p.shHalfX * 0.94, p.elbowX, tArm);
    const armLRing = sampleSliceRing(sdf, p.yArmMeas, armLCx, -0.01 * p.s, 32, 0.18);
    const armRRing = sampleSliceRing(sdf, p.yArmMeas, -armLCx, -0.01 * p.s, 32, 0.18);

    const rings = [
      { key: 'belly', accent: true, mesh: buildRibbonFromContour(bellyRing, p.yBelly, 0.0038, 0.0052) },
      { key: 'waist', accent: false, mesh: buildRibbonFromContour(waistRing, p.yWaist, 0.0032, 0.0030) },
      { key: 'chest', accent: false, mesh: buildRibbonFromContour(chestRing, p.yChest, 0.0032, 0.0030) },
      { key: 'hips', accent: false, mesh: buildRibbonFromContour(hipsRing, p.yHips, 0.0032, 0.0030) },
      { key: 'neck', accent: false, mesh: buildRibbonFromContour(neckRing, 0.868 * p.H, 0.0028, 0.0024) },
      { key: 'thigh_l', accent: false, mesh: buildRibbonFromContour(thighLRing, p.yThighMeas, 0.0028, 0.0026) },
      { key: 'thigh_r', accent: false, mesh: buildRibbonFromContour(thighRRing, p.yThighMeas, 0.0028, 0.0026) },
      { key: 'arm_l', accent: false, mesh: buildRibbonFromContour(armLRing, p.yArmMeas, 0.0026, 0.0024) },
      { key: 'arm_r', accent: false, mesh: buildRibbonFromContour(armRRing, p.yArmMeas, 0.0026, 0.0024) }
    ];

    const bellyPerimeterCm = ringPerimeterCm(bellyRing);
    let bellyMaxFrontZ = -Infinity;
    let bellyMinBackZ = Infinity;
    let bellyMaxX = 0;
    for (const pt of bellyRing) {
      if (pt.z > bellyMaxFrontZ) bellyMaxFrontZ = pt.z;
      if (pt.z < bellyMinBackZ) bellyMinBackZ = pt.z;
      if (Math.abs(pt.x) > bellyMaxX) bellyMaxX = Math.abs(pt.x);
    }

    // Check arm separation midpoint at belly height
    let armMinX = Infinity;
    for (const pt of armLRing) {
      if (pt.x < armMinX) armMinX = pt.x;
    }
    const midArmTorsoX = 0.5 * (bellyMaxX + armMinX);
    const armSeparationSdf = sdf(midArmTorsoX, p.yBelly, 0);

    return {
      measurements: meas,
      positions: mesh.positions,
      normals: mesh.normals,
      ao: mesh.ao,
      indices: mesh.indices,
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
      rings,
      stats: {
        bellyPerimeterCm,
        waistPerimeterCm: ringPerimeterCm(waistRing),
        chestPerimeterCm: ringPerimeterCm(chestRing),
        hipsPerimeterCm: ringPerimeterCm(hipsRing),
        neckPerimeterCm: ringPerimeterCm(neckRing),
        bellyMaxFrontZCm: bellyMaxFrontZ * 100,
        bellyDepthCm: (bellyMaxFrontZ - bellyMinBackZ) * 100,
        maxTorsoHalfXCm: bellyMaxX * 100,
        leftArmInnerXCm: armMinX * 100,
        armSeparationMidSdfCm: armSeparationSdf * 100,
        heightM: p.H
      }
    };
  }

  function measureRingStats(rawMeasurements) {
    const { p, torsoSdf } = calibrateBody(rawMeasurements);
    const bellyRing = sampleSliceRing(torsoSdf, p.yBelly, 0, Math.max(0, p.bellyExcessR * 0.65), 64, 0.50);
    let bellyMaxFrontZ = -Infinity;
    let bellyMinBackZ = Infinity;
    for (const pt of bellyRing) {
      if (pt.z > bellyMaxFrontZ) bellyMaxFrontZ = pt.z;
      if (pt.z < bellyMinBackZ) bellyMinBackZ = pt.z;
    }
    return {
      bellyPerimeterCm: ringPerimeterCm(bellyRing),
      bellyMaxFrontZCm: bellyMaxFrontZ * 100,
      bellyDepthCm: (bellyMaxFrontZ - bellyMinBackZ) * 100,
      heightM: p.H
    };
  }

  function buildFloorPlinth(radiusM, segs) {
    const positions = [0, 0, 0];
    const normals = [0, 1, 0];
    const ao = [1];
    const indices = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      positions.push(Math.sin(a) * radiusM, 0, Math.cos(a) * radiusM);
      normals.push(0, 1, 0);
      ao.push(0.85);
    }
    for (let i = 0; i < segs; i += 1) {
      const a = 1 + i;
      const b = 1 + ((i + 1) % segs);
      indices.push(0, a, b);
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      ao: new Float32Array(ao),
      indices: new Uint16Array(indices)
    };
  }

  // ===== Matrix Math =====
  function mat4Perspective(fovYRad, aspect, near, far) {
    const f = 1 / Math.tan(fovYRad / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ]);
  }

  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0];
    let zy = eye[1] - target[1];
    let zz = eye[2] - target[2];
    const zLen = Math.hypot(zx, zy, zz) || 1;
    zx /= zLen; zy /= zLen; zz /= zLen;

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    const xLen = Math.hypot(xx, xy, xz) || 1;
    xx /= xLen; xy /= xLen; xz /= xLen;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1
    ]);
  }

  function mat4Multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c += 1) {
      for (let r = 0; r < 4; r += 1) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  const VERT_SRC = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute float aAO;
    uniform mat4 uMVP;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vAO;
    void main() {
      vNormal = normalize(aNormal);
      vWorldPos = aPosition;
      vAO = aAO;
      gl_Position = uMVP * vec4(aPosition, 1.0);
    }
  `;

  // Matte sculptural 3D-body-scanner shading with baked SDF AO
  const FRAG_SRC = `
    precision mediump float;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vAO;
    uniform vec3 uColor;
    uniform vec3 uEye;
    uniform float uAlpha;
    uniform float uIsGhost;
    uniform float uUnlit;
    void main() {
      vec3 N = normalize(vNormal);
      vec3 V = normalize(uEye - vWorldPos);
      if (uUnlit > 0.5) {
        gl_FragColor = vec4(uColor, uAlpha);
        return;
      }

      vec3 keyDir = normalize(vec3(0.55, 0.72, 0.85));
      vec3 fillDir = normalize(vec3(-0.78, 0.25, 0.50));
      vec3 rimDir = normalize(vec3(-0.15, 0.55, -0.92));

      // Wrap (half-Lambert) diffuse gives silky, natural sculptural falloff
      float wrapKey = clamp((dot(N, keyDir) + 0.35) / 1.35, 0.0, 1.0);
      float diffFill = max(dot(N, fillDir), 0.0);
      float diffRim = max(dot(N, rimDir), 0.0);
      float hemi = N.y * 0.5 + 0.5;
      float ao = clamp(vAO, 0.38, 1.0);

      vec3 Hkey = normalize(keyDir + V);
      float spec = pow(max(dot(N, Hkey), 0.0), 16.0) * 0.085;
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

      if (uIsGhost > 0.5) {
        vec3 col = uColor * (0.42 + 0.58 * wrapKey) + vec3(1.0, 0.84, 0.48) * (fresnel * 0.80);
        float alpha = clamp(uAlpha * (0.28 + fresnel * 0.72), 0.0, 0.76);
        gl_FragColor = vec4(col, alpha);
        return;
      }

      vec3 ambient = uColor * mix(vec3(0.20, 0.23, 0.28), vec3(0.42, 0.43, 0.45), hemi) * ao;
      vec3 keyCol = uColor * vec3(1.02, 0.99, 0.95) * (wrapKey * 0.72) * (0.35 + 0.65 * ao);
      vec3 fillCol = uColor * vec3(0.76, 0.85, 0.98) * (diffFill * 0.30) * ao;
      vec3 rimCol = vec3(0.72, 0.90, 0.90) * (diffRim * 0.16 + fresnel * 0.20);
      vec3 finalColor = ambient + keyCol + fillCol + rimCol + vec3(spec * ao);

      gl_FragColor = vec4(finalColor, uAlpha);
    }
  `;

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('Shader compile failed: ' + log);
    }
    return sh;
  }

  function createProgram(gl, vSrc, fSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Program link failed: ' + gl.getProgramInfoLog(prog));
    }
    return prog;
  }

  function uploadMesh(gl, meshData) {
    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, meshData.positions, gl.STATIC_DRAW);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, meshData.normals, gl.STATIC_DRAW);

    const aoArr = meshData.ao || new Float32Array(meshData.positions.length / 3).fill(1.0);
    const aoBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, aoBuf);
    gl.bufferData(gl.ARRAY_BUFFER, aoArr, gl.STATIC_DRAW);

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, meshData.indices, gl.STATIC_DRAW);

    return { posBuf, normBuf, aoBuf, idxBuf, count: meshData.indices.length };
  }

  function deleteGpuMesh(gl, gpu) {
    if (!gpu) return;
    gl.deleteBuffer(gpu.posBuf);
    gl.deleteBuffer(gpu.normBuf);
    gl.deleteBuffer(gpu.aoBuf);
    gl.deleteBuffer(gpu.idxBuf);
  }

  const ANGLE_PRESETS = {
    front: { yaw: 0.0, pitch: 0.04 },
    threeQuarter: { yaw: 0.62, pitch: 0.06 },
    side: { yaw: Math.PI / 2, pitch: 0.03 },
    back: { yaw: Math.PI, pitch: 0.04 }
  };

  function create2DFallbackViewer(canvas, opts) {
    let state = {
      modelA: buildBodyMesh(opts.modelA, { quality: 'fast' }),
      modelB: buildBodyMesh(opts.modelB, { quality: 'fast' }),
      mode: opts.mode || 'side-by-side',
      angle: opts.angle || 'threeQuarter',
      showRings: opts.showRings !== false
    };

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(240, Math.round(rect.width || 360));
      const h = Math.max(240, Math.round(rect.height || 380));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      const grad = ctx.createRadialGradient(w / 2, h * 0.45, 20, w / 2, h * 0.5, Math.max(w, h) * 0.7);
      grad.addColorStop(0, '#1e293b');
      grad.addColorStop(1, '#0f172a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const isSide = state.angle === 'side';
      const drawOutline = (mesh, cx, fill, scalePx) => {
        ctx.fillStyle = fill;
        const n = mesh.positions.length / 3;
        ctx.beginPath();
        for (let i = 0; i < n; i += 4) {
          const x = mesh.positions[i * 3];
          const y = mesh.positions[i * 3 + 1];
          const z = mesh.positions[i * 3 + 2];
          const px = cx + (isSide ? z : x) * scalePx;
          const py = h * 0.90 - y * scalePx;
          ctx.rect(px - 1.2, py - 1.2, 2.4, 2.4);
        }
        ctx.fill();
      };

      const scalePx = (h * 0.74) / Math.max(state.modelA.stats.heightM, state.modelB.stats.heightM);
      if (state.mode === 'side-by-side') {
        drawOutline(state.modelA, w * 0.26, '#d1cdc7', scalePx);
        drawOutline(state.modelB, w * 0.74, '#7fd1cb', scalePx);
      } else if (state.mode === 'overlay') {
        drawOutline(state.modelB, w * 0.5, '#7fd1cb', scalePx);
        drawOutline(state.modelA, w * 0.5, 'rgba(245, 158, 11, 0.45)', scalePx);
      } else {
        drawOutline(state.modelB, w * 0.5, '#7fd1cb', scalePx);
      }
      ctx.restore();
    };

    draw();
    return {
      isWebGL: false,
      setModels(a, b, modelOpts) {
        const q = (modelOpts && modelOpts.quality) || 'fast';
        if (a) state.modelA = buildBodyMesh(a, { quality: q });
        if (b) state.modelB = buildBodyMesh(b, { quality: q });
        draw();
      },
      setMode(m) { state.mode = m; draw(); },
      setAngle(a) { state.angle = a; draw(); },
      setShowRings(v) { state.showRings = v; draw(); },
      setZoom() {},
      resize: draw,
      destroy() {}
    };
  }

  function createViewer(canvas, options) {
    const opts = options || {};
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { antialias: true, alpha: false, powerPreference: 'high-performance' })
        || canvas.getContext('experimental-webgl', { antialias: true, alpha: false });
    } catch (_) {
      gl = null;
    }

    if (!gl) {
      return create2DFallbackViewer(canvas, opts);
    }

    const prog = createProgram(gl, VERT_SRC, FRAG_SRC);
    const locs = {
      aPosition: gl.getAttribLocation(prog, 'aPosition'),
      aNormal: gl.getAttribLocation(prog, 'aNormal'),
      aAO: gl.getAttribLocation(prog, 'aAO'),
      uMVP: gl.getUniformLocation(prog, 'uMVP'),
      uColor: gl.getUniformLocation(prog, 'uColor'),
      uEye: gl.getUniformLocation(prog, 'uEye'),
      uAlpha: gl.getUniformLocation(prog, 'uAlpha'),
      uIsGhost: gl.getUniformLocation(prog, 'uIsGhost'),
      uUnlit: gl.getUniformLocation(prog, 'uUnlit')
    };

    let mode = opts.mode || 'side-by-side';
    let showRings = opts.showRings !== false;
    let zoom = clamp(Number(opts.zoom) || 1.0, 0.72, 1.9);

    const initPreset = ANGLE_PRESETS[opts.angle || 'threeQuarter'] || ANGLE_PRESETS.threeQuarter;
    let yaw = initPreset.yaw;
    let pitch = initPreset.pitch;
    let targetYaw = yaw;
    let targetPitch = pitch;

    let meshA = null;
    let meshB = null;
    let gpuA = null;
    let gpuB = null;
    let ringsGpuA = [];
    let ringsGpuB = [];
    const plinthGpu = uploadMesh(gl, buildFloorPlinth(0.56, 64));

    let rafId = null;
    let disposed = false;

    const uploadModelSet = (raw, prevGpu, prevRings, quality) => {
      deleteGpuMesh(gl, prevGpu);
      for (const r of prevRings) deleteGpuMesh(gl, r.gpu);
      const built = buildBodyMesh(raw, { quality: quality || 'high' });
      const bodyGpu = uploadMesh(gl, built);
      const ringGpus = built.rings.map((r) => ({
        key: r.key,
        accent: r.accent,
        gpu: uploadMesh(gl, r.mesh)
      }));
      return { built, bodyGpu, ringGpus };
    };

    const setModels = (rawA, rawB, modelOpts) => {
      const quality = (modelOpts && modelOpts.quality) || 'high';
      if (rawA) {
        const resA = uploadModelSet(rawA, gpuA, ringsGpuA, quality);
        meshA = resA.built;
        gpuA = resA.bodyGpu;
        ringsGpuA = resA.ringGpus;
      }
      if (rawB) {
        const resB = uploadModelSet(rawB, gpuB, ringsGpuB, quality);
        meshB = resB.built;
        gpuB = resB.bodyGpu;
        ringsGpuB = resB.ringGpus;
      }
      requestDraw();
    };

    const bindAndDraw = (gpu, mvp, eye, color, alpha, isGhost, unlit) => {
      gl.uniformMatrix4fv(locs.uMVP, false, mvp);
      gl.uniform3fv(locs.uEye, eye);
      gl.uniform3fv(locs.uColor, color);
      gl.uniform1f(locs.uAlpha, alpha);
      gl.uniform1f(locs.uIsGhost, isGhost ? 1.0 : 0.0);
      gl.uniform1f(locs.uUnlit, unlit ? 1.0 : 0.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posBuf);
      gl.vertexAttribPointer(locs.aPosition, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(locs.aPosition);

      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.normBuf);
      gl.vertexAttribPointer(locs.aNormal, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(locs.aNormal);

      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.aoBuf);
      gl.vertexAttribPointer(locs.aAO, 1, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(locs.aAO);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.idxBuf);
      gl.drawElements(gl.TRIANGLES, gpu.count, gl.UNSIGNED_SHORT, 0);
    };

    const renderSceneInViewport = (x, y, vpW, vpH, drawFn) => {
      gl.viewport(x, y, vpW, vpH);
      gl.scissor(x, y, vpW, vpH);
      const aspect = Math.max(0.2, vpW / Math.max(1, vpH));
      const heightM = Math.max(meshA ? meshA.stats.heightM : 1.75, meshB ? meshB.stats.heightM : 1.75);
      // Generous headroom beneath top badges (especially on 390px mobile side-by-side)
      const targetY = mode === 'side-by-side' ? heightM * 0.56 : heightM * 0.53;
      const baseDist = mode === 'side-by-side' ? heightM * 2.38 : heightM * 1.92;
      const dist = baseDist / zoom;
      const eye = [
        Math.sin(yaw) * Math.cos(pitch) * dist,
        targetY + Math.sin(pitch) * dist,
        Math.cos(yaw) * Math.cos(pitch) * dist
      ];
      const proj = mat4Perspective(0.62, aspect, 0.1, 15.0);
      const view = mat4LookAt(eye, [0, targetY, 0], [0, 1, 0]);
      const mvp = mat4Multiply(proj, view);
      drawFn(mvp, eye);
    };

    const drawRings = (ringList, mvp, eye, alpha) => {
      if (!showRings) return;
      gl.disable(gl.CULL_FACE);
      for (const r of ringList) {
        const col = r.accent ? [0.98, 0.68, 0.18] : [0.38, 0.88, 0.84];
        bindAndDraw(r.gpu, mvp, eye, col, alpha, false, true);
      }
      gl.enable(gl.CULL_FACE);
    };

    const renderFrame = () => {
      if (disposed) return;
      rafId = null;

      const dy = targetYaw - yaw;
      const dp = targetPitch - pitch;
      let animating = false;
      if (Math.abs(dy) > 0.002 || Math.abs(dp) > 0.002) {
        yaw += dy * 0.18;
        pitch += dp * 0.18;
        animating = true;
      } else {
        yaw = targetYaw;
        pitch = targetPitch;
      }

      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round((rect.width || 360) * dpr));
      const targetH = Math.max(1, Math.round((rect.height || 380) * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      gl.useProgram(prog);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.enable(gl.SCISSOR_TEST);

      gl.viewport(0, 0, targetW, targetH);
      gl.scissor(0, 0, targetW, targetH);
      gl.clearColor(0.082, 0.118, 0.184, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const colorA = [0.82, 0.80, 0.78]; // warm studio alabaster/stone
      const colorB = [0.52, 0.80, 0.78]; // calm matte teal-stone
      const colorGhostA = [0.97, 0.62, 0.16]; // amber Fresnel ghost
      const floorCol = [0.16, 0.22, 0.31];

      if (mode === 'side-by-side') {
        const halfW = Math.floor(targetW / 2);
        renderSceneInViewport(0, 0, halfW, targetH, (mvp, eye) => {
          bindAndDraw(plinthGpu, mvp, eye, floorCol, 1.0, false, true);
          bindAndDraw(gpuA, mvp, eye, colorA, 1.0, false, false);
          drawRings(ringsGpuA, mvp, eye, 0.92);
        });
        renderSceneInViewport(halfW, 0, targetW - halfW, targetH, (mvp, eye) => {
          bindAndDraw(plinthGpu, mvp, eye, floorCol, 1.0, false, true);
          bindAndDraw(gpuB, mvp, eye, colorB, 1.0, false, false);
          drawRings(ringsGpuB, mvp, eye, 0.95);
        });
      } else if (mode === 'overlay') {
        renderSceneInViewport(0, 0, targetW, targetH, (mvp, eye) => {
          bindAndDraw(plinthGpu, mvp, eye, floorCol, 1.0, false, true);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
          bindAndDraw(gpuB, mvp, eye, colorB, 1.0, false, false);
          drawRings(ringsGpuB, mvp, eye, 0.92);

          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          gl.cullFace(gl.BACK);
          bindAndDraw(gpuA, mvp, eye, colorGhostA, 0.62, true, false);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        });
      } else {
        renderSceneInViewport(0, 0, targetW, targetH, (mvp, eye) => {
          bindAndDraw(plinthGpu, mvp, eye, floorCol, 1.0, false, true);
          bindAndDraw(gpuB, mvp, eye, colorB, 1.0, false, false);
          drawRings(ringsGpuB, mvp, eye, 0.95);
        });
      }

      gl.disable(gl.SCISSOR_TEST);
      if (animating) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    const requestDraw = () => {
      if (disposed || rafId !== null) return;
      rafId = requestAnimationFrame(renderFrame);
    };

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      }
    };

    const onPointerMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      yaw -= dx * 0.011;
      pitch = clamp(pitch + dy * 0.008, -0.35, 0.45);
      targetYaw = yaw;
      targetPitch = pitch;
      requestDraw();
    };

    const onPointerUp = () => {
      dragging = false;
    };

    const onWheel = (e) => {
      e.preventDefault();
      zoom = clamp(zoom + (e.deltaY > 0 ? -0.08 : 0.08), 0.72, 1.9);
      requestDraw();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => requestDraw());
      ro.observe(canvas);
    }

    setModels(opts.modelA || DEFAULTS, opts.modelB || DEFAULTS, { quality: 'high' });

    return {
      isWebGL: true,
      setModels,
      getStats() {
        return {
          modelA: meshA ? meshA.stats : null,
          modelB: meshB ? meshB.stats : null,
          vertexCount: meshB ? meshB.vertexCount : 0,
          triangleCount: meshB ? meshB.triangleCount : 0
        };
      },
      setMode(m) {
        mode = m;
        requestDraw();
      },
      setAngle(name) {
        const preset = ANGLE_PRESETS[name] || ANGLE_PRESETS.threeQuarter;
        let diff = preset.yaw - (yaw % (Math.PI * 2));
        if (diff > Math.PI) diff -= Math.PI * 2;
        if (diff < -Math.PI) diff += Math.PI * 2;
        targetYaw = yaw + diff;
        targetPitch = preset.pitch;
        requestDraw();
      },
      setShowRings(val) {
        showRings = Boolean(val);
        requestDraw();
      },
      setZoom(val) {
        zoom = clamp(Number(val) || 1.0, 0.72, 1.9);
        requestDraw();
      },
      resize() {
        requestDraw();
      },
      destroy() {
        disposed = true;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        canvas.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('wheel', onWheel);
        if (ro) ro.disconnect();

        deleteGpuMesh(gl, gpuA);
        deleteGpuMesh(gl, gpuB);
        deleteGpuMesh(gl, plinthGpu);
        for (const r of ringsGpuA) deleteGpuMesh(gl, r.gpu);
        for (const r of ringsGpuB) deleteGpuMesh(gl, r.gpu);
        gl.deleteProgram(prog);

        const ext = gl.getExtension && gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      }
    };
  }

  const api = {
    DEFAULTS,
    normalizeMeasurements,
    buildBodyMesh,
    measureRingStats,
    createViewer
  };

  if (typeof window !== 'undefined') {
    window.Body3D = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
