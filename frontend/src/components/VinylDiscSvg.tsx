import { useMemo } from "react";
import type { VinylDiscSpec } from "../lib/vinylPressing";

interface VinylDiscSvgProps {
  disc: VinylDiscSpec;
  uid: string;
  mini?: boolean;
  discIdx?: number;
  onHitClick?: () => void;
}

function makeRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function VinylDiscSvg({
  disc,
  uid,
  mini = false,
  discIdx = 0,
  onHitClick,
}: VinylDiscSvgProps) {
  const safeId = useMemo(
    () => `vd-${uid.replace(/[^a-zA-Z0-9]/g, "")}-${mini ? "m" : "f"}`,
    [uid, mini],
  );

  const c = 132;
  const R = 129;
  const discOpacity =
    disc.finish === "translucent" ? 0.74 : disc.finish === "smoke" ? 0.88 : 1;
  const rotorDelay = `${(-discIdx * 4.3).toFixed(1)}s`;
  const sloshDelay = `${(-discIdx * 2.7).toFixed(1)}s`;
  const labelR = mini ? 46 : 44;
  const isLiquid = disc.finish === "liquid";
  const isClearShell = isLiquid && disc.base.toLowerCase() === "#c4c9cf";

  const procedural = useMemo(() => {
    const rng = makeRng(uid);
    if (disc.finish === "swirl") {
      const ribbons = Array.from({ length: 8 }, (_, i) => {
        const ang = (i / 8) * Math.PI * 2 + rng() * 0.4;
        const r1 = 44 + rng() * 34;
        const r2 = 88 + rng() * 44;
        return {
          d: `M ${(c + Math.cos(ang) * r1).toFixed(1)} ${(c + Math.sin(ang) * r1).toFixed(1)} Q ${(c + Math.cos(ang + 0.65) * (r2 + 22)).toFixed(1)} ${(c + Math.sin(ang + 0.65) * (r2 + 22)).toFixed(1)} ${(c + Math.cos(ang + 1.3) * r2).toFixed(1)} ${(c + Math.sin(ang + 1.3) * r2).toFixed(1)}`,
          stroke: i % 2 === 0 ? disc.secondary : disc.tertiary || disc.secondary,
          sw: 12 + rng() * 14,
          op: 0.56 + rng() * 0.28,
        };
      });
      return { ribbons, splats: [], clouds: [], specks: [], smokePlumes: [], smokeWisps: [], droplets: [], bubbles: [] };
    }
    if (disc.finish === "smoke") {
      // Cluster billowing smoke into 2 sweeping asymmetric bands across translucent vinyl
      const bandAngles = [rng() * Math.PI * 2, 0];
      bandAngles[1] = bandAngles[0] + Math.PI * (0.88 + rng() * 0.28);
      const plumeCount = mini ? 3 : 7;
      const smokePlumes = Array.from({ length: plumeCount }, (_, i) => {
        const band = bandAngles[i % 2];
        const ang = band + (rng() - 0.5) * 1.15;
        const rad = i % 3 === 0 ? 44 + rng() * 34 : 74 + rng() * 42;
        return {
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          rx: mini ? 54 + rng() * 24 : 46 + rng() * 36,
          ry: mini ? 34 + rng() * 18 : 26 + rng() * 24,
          rot: Math.round((ang * 180) / Math.PI + (rng() - 0.5) * 55),
          col: i % 3 === 1 ? disc.tertiary || disc.secondary : disc.secondary,
          op: mini ? 0.85 : 0.72 + rng() * 0.22,
        };
      });
      const smokeWisps = !mini
        ? Array.from({ length: 6 }, (_, i) => {
            const band = bandAngles[i % 2];
            const ang = band + (rng() - 0.5) * 0.9;
            const r0 = 46 + rng() * 18;
            const rMid = 78 + rng() * 24;
            const rEnd = 104 + rng() * 26;
            const x0 = c + Math.cos(ang) * r0;
            const y0 = c + Math.sin(ang) * r0;
            const cx1 = c + Math.cos(ang + 0.55) * rMid;
            const cy1 = c + Math.sin(ang + 0.55) * rMid;
            const x1 = c + Math.cos(ang + 0.95) * rEnd;
            const y1 = c + Math.sin(ang + 0.95) * rEnd;
            return {
              d: `M ${x0.toFixed(1)} ${y0.toFixed(1)} Q ${cx1.toFixed(1)} ${cy1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`,
              stroke: i % 2 === 0 ? disc.secondary : disc.tertiary || disc.secondary,
              sw: 8 + rng() * 10,
              op: 0.22 + rng() * 0.16,
            };
          })
        : [];
      return { ribbons: [], splats: [], clouds: [], specks: [], smokePlumes, smokeWisps, droplets: [], bubbles: [] };
    }
    if (disc.finish === "splatter") {
      const cols = [disc.secondary, disc.tertiary || disc.secondary];
      const count = mini ? 10 : 26;
      const splats = Array.from({ length: count }, (_, i) => {
        const ang = rng() * Math.PI * 2;
        const len = 62 + rng() * 68;
        const spread = 2.5 + rng() * 5.2;
        const x1 = c + Math.cos(ang) * 40;
        const y1 = c + Math.sin(ang) * 40;
        const px = -Math.sin(ang) * spread;
        const py = Math.cos(ang) * spread;
        const x2 = c + Math.cos(ang) * len;
        const y2 = c + Math.sin(ang) * len;
        const dot = !mini
          ? {
              cx: c + Math.cos(ang + (rng() - 0.5) * 0.14) * (len + rng() * 14),
              cy: c + Math.sin(ang + (rng() - 0.5) * 0.14) * (len + rng() * 14),
              r: 1.6 + rng() * 3.4,
            }
          : null;
        return {
          points: `${(x1 + px * 0.45).toFixed(1)},${(y1 + py * 0.45).toFixed(1)} ${(x1 - px * 0.45).toFixed(1)},${(y1 - py * 0.45).toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`,
          fill: cols[i % cols.length],
          op: 0.76 + rng() * 0.2,
          dot,
        };
      });
      return { ribbons: [], splats, clouds: [], specks: [], smokePlumes: [], smokeWisps: [], droplets: [], bubbles: [] };
    }
    if (disc.finish === "galaxy") {
      const clouds = Array.from({ length: 6 }, (_, i) => {
        const ang = (i / 6) * Math.PI * 2 + rng() * 0.5;
        const rad = 52 + rng() * 44;
        const cx = c + Math.cos(ang) * rad;
        const cy = c + Math.sin(ang) * rad;
        return {
          cx,
          cy,
          rx: 52 + rng() * 28,
          ry: 28 + rng() * 22,
          rot: Math.round(rng() * 180),
          col: i % 2 === 0 ? disc.secondary : disc.tertiary || disc.secondary,
        };
      });
      const specks = !mini
        ? Array.from({ length: 34 }, () => {
            const ang = rng() * Math.PI * 2;
            const r = 52 + rng() * 72;
            return {
              cx: c + Math.cos(ang) * r,
              cy: c + Math.sin(ang) * r,
              r: 0.8 + rng() * 1.4,
              op: 0.42 + rng() * 0.45,
            };
          })
        : [];
      return { ribbons: [], splats: [], clouds, specks, smokePlumes: [], smokeWisps: [], droplets: [], bubbles: [] };
    }
    if (disc.finish === "liquid") {
      const dropletCount = mini ? 0 : 7;
      const droplets = Array.from({ length: dropletCount }, (_, i) => {
        // Small oil/liquid residue beads clinging near the outer wall or just above the meniscus
        if (i < 4) {
          const rimAng = i % 2 === 0 ? Math.PI * (0.94 + rng() * 0.24) : Math.PI * (-0.18 + rng() * 0.24);
          const rad = 104 + rng() * 14;
          const r = 1.8 + rng() * 2.5;
          return {
            cx: c + Math.cos(rimAng) * rad,
            cy: c + Math.sin(rimAng) * rad,
            rx: r * (1.0 + rng() * 0.4),
            ry: r * (0.68 + rng() * 0.28),
            rot: Math.round(((rimAng * 180) / Math.PI) + 90),
            op: 0.58 + rng() * 0.24,
          };
        }
        const r = 1.6 + rng() * 2.2;
        return {
          cx: 56 + rng() * 152,
          cy: 112 + rng() * 16,
          rx: r * (1.1 + rng() * 0.4),
          ry: r * (0.72 + rng() * 0.26),
          rot: Math.round((rng() - 0.5) * 35),
          op: 0.55 + rng() * 0.24,
        };
      });
      const bubbleCount = mini ? 0 : 9;
      const bubbles = Array.from({ length: bubbleCount }, (_, i) => {
        const ang = i < 6 ? 0.25 + rng() * (Math.PI - 0.5) : Math.PI * (1.08 + rng() * 0.84);
        const rad = i < 6 ? 60 + rng() * 50 : 78 + rng() * 38;
        return {
          cx: c + Math.cos(ang) * rad,
          cy: c + Math.sin(ang) * rad,
          r: i < 6 ? 1.4 + rng() * 2.6 : 1.1 + rng() * 1.6,
          inPool: i < 6,
        };
      });
      return { ribbons: [], splats: [], clouds: [], specks: [], smokePlumes: [], smokeWisps: [], droplets, bubbles };
    }
    return { ribbons: [], splats: [], clouds: [], specks: [], smokePlumes: [], smokeWisps: [], droplets: [], bubbles: [] };
  }, [disc.finish, disc.secondary, disc.tertiary, mini, uid]);

  const grooveRadii = [122, 116, 110, 104, 98, 92, 86, 80, 74, 68, 62];
  const showCatchArcs =
    !mini &&
    (disc.finish === "black" || disc.finish === "solid" || disc.finish === "translucent");

  const grooveLines =
    !mini &&
    grooveRadii.map((r, i) => (
      <circle
        key={r}
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke={
          isLiquid
            ? i % 2 === 0
              ? "rgba(255,255,255,0.10)"
              : "rgba(0,0,0,0.14)"
            : i % 2 === 0
              ? "rgba(255,255,255,0.085)"
              : "rgba(0,0,0,0.20)"
        }
        strokeWidth={0.85}
      />
    ));

  const body = (
    <>
      {disc.finish === "black" && <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />}
      {disc.finish === "solid" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} opacity={0.72} />
        </>
      )}
      {disc.finish === "translucent" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          <circle
            cx={c}
            cy={c}
            r={R - 1.5}
            fill="none"
            stroke={disc.secondary || "#ffffff"}
            strokeOpacity={0.48}
            strokeWidth={2.2}
          />
        </>
      )}
      {disc.finish === "split" && (
        <>
          <rect x={0} y={0} width={264} height={264} fill={disc.base} />
          <polygon
            points="0,0 264,0 0,264"
            fill={disc.secondary}
            transform="rotate(14 132 132) scale(1.2) translate(-22 -22)"
          />
        </>
      )}
      {disc.finish === "metallic" && <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />}
      {disc.finish === "swirl" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          {procedural.ribbons.map((rb, idx) => (
            <path
              key={idx}
              d={rb.d}
              fill="none"
              stroke={rb.stroke}
              strokeWidth={rb.sw}
              strokeLinecap="round"
              opacity={rb.op}
            />
          ))}
        </>
      )}
      {disc.finish === "smoke" && (
        <>
          <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-b)`} />
          {procedural.smokePlumes.map((pl, idx) => (
            <ellipse
              key={`pl-${idx}`}
              cx={pl.cx}
              cy={pl.cy}
              rx={pl.rx}
              ry={pl.ry}
              transform={`rotate(${pl.rot} ${pl.cx.toFixed(1)} ${pl.cy.toFixed(1)})`}
              fill={`url(#${safeId}-sm${idx})`}
              opacity={pl.op}
            />
          ))}
          {procedural.smokeWisps.map((ws, idx) => (
            <g key={`ws-${idx}`}>
              <path
                d={ws.d}
                fill="none"
                stroke={ws.stroke}
                strokeWidth={ws.sw * 1.9}
                strokeLinecap="round"
                opacity={ws.op * 0.42}
              />
              <path
                d={ws.d}
                fill="none"
                stroke={ws.stroke}
                strokeWidth={ws.sw * 0.65}
                strokeLinecap="round"
                opacity={ws.op}
              />
            </g>
          ))}
          <circle
            cx={c}
            cy={c}
            r={R - 1.5}
            fill="none"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth={2.0}
          />
        </>
      )}
      {disc.finish === "splatter" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} opacity={0.88} />
          {procedural.splats.map((sp, idx) => (
            <g key={idx}>
              <polygon points={sp.points} fill={sp.fill} opacity={sp.op} />
              {sp.dot && (
                <circle cx={sp.dot.cx} cy={sp.dot.cy} r={sp.dot.r} fill={sp.fill} opacity={0.88} />
              )}
            </g>
          ))}
        </>
      )}
      {disc.finish === "galaxy" && (
        <>
          <circle cx={c} cy={c} r={R} fill={disc.base} />
          {procedural.clouds.map((cl, idx) => (
            <ellipse
              key={idx}
              cx={cl.cx}
              cy={cl.cy}
              rx={cl.rx}
              ry={cl.ry}
              transform={`rotate(${cl.rot} ${cl.cx} ${cl.cy})`}
              fill={`url(#${safeId}-g${idx})`}
            />
          ))}
          {procedural.specks.map((sk, idx) => (
            <circle
              key={idx}
              cx={sk.cx}
              cy={sk.cy}
              r={sk.r}
              fill={disc.tertiary || "#fff"}
              opacity={sk.op}
            />
          ))}
        </>
      )}
      {!isLiquid && grooveLines}
      {showCatchArcs && (
        <>
          <circle
            cx={c}
            cy={c}
            r={108}
            fill="none"
            stroke="rgba(255,255,255,0.075)"
            strokeWidth={1.1}
            strokeDasharray="42 180"
          />
          <circle
            cx={c}
            cy={c}
            r={84}
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth={1}
            strokeDasharray="28 140"
            transform="rotate(135 132 132)"
          />
        </>
      )}
    </>
  );

  // Organic lower crescent meniscus filling ~46% of the double-walled chamber
  const liquidPoolPath =
    "M -12 132 C 26 116, 62 146, 102 130 C 138 115, 168 148, 212 128 C 242 114, 260 124, 276 128 L 276 280 L -12 280 Z";
  const liquidDepthPath =
    "M -12 152 C 34 138, 74 166, 120 150 C 160 136, 198 164, 276 144 L 276 280 L -12 280 Z";
  const meniscusWavePath =
    "M -12 132 C 26 116, 62 146, 102 130 C 138 115, 168 148, 212 128 C 242 114, 260 124, 276 128";
  const miniPoolPath =
    "M -10 136 C 48 114, 128 156, 206 122 C 238 110, 258 118, 276 122 L 276 280 L -10 280 Z";
  const miniWavePath =
    "M -10 136 C 48 114, 128 156, 206 122 C 238 110, 258 118, 276 122";

  return (
    <svg viewBox="0 0 264 264" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id={`${safeId}-clip`}>
          <circle cx={c} cy={c} r={R} />
        </clipPath>
        {isLiquid && (
          <clipPath id={`${safeId}-chamber`}>
            <path
              fillRule="evenodd"
              d={`M ${c} ${c - 123} A 123 123 0 1 0 ${c} ${c + 123} A 123 123 0 1 0 ${c} ${c - 123} Z M ${c} ${c - 51} A 51 51 0 1 1 ${c} ${c + 51} A 51 51 0 1 1 ${c} ${c - 51} Z`}
            />
          </clipPath>
        )}
        <linearGradient id={`${safeId}-sheen`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="rgba(255,255,255,0)" />
          <stop offset="30%" stopColor="rgba(255,255,255,0.20)" />
          <stop offset="47%" stopColor="rgba(255,255,255,0.02)" />
          <stop offset="68%" stopColor="rgba(255,255,255,0.16)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0)" />
        </linearGradient>
        {disc.finish === "black" && (
          <radialGradient id={`${safeId}-b`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#1b1c20" />
            <stop offset="48%" stopColor="#090a0c" />
            <stop offset="78%" stopColor="#18191d" />
            <stop offset="100%" stopColor="#060708" />
          </radialGradient>
        )}
        {disc.finish === "solid" && (
          <radialGradient id={`${safeId}-b`} cx="44%" cy="38%" r="62%">
            <stop offset="0%" stopColor={disc.secondary || disc.base} />
            <stop offset="72%" stopColor={disc.base} />
            <stop offset="100%" stopColor="rgba(0,0,0,0.45)" />
          </radialGradient>
        )}
        {disc.finish === "translucent" && (
          <radialGradient id={`${safeId}-b`} cx="50%" cy="50%" r="52%">
            <stop offset="0%" stopColor={disc.base} stopOpacity={0.88} />
            <stop offset="58%" stopColor={disc.base} stopOpacity={0.62} />
            <stop offset="88%" stopColor={disc.secondary || disc.base} stopOpacity={0.78} />
            <stop offset="100%" stopColor={disc.secondary || disc.base} stopOpacity={0.96} />
          </radialGradient>
        )}
        {disc.finish === "smoke" && (
          <>
            <radialGradient id={`${safeId}-b`} cx="46%" cy="40%" r="58%">
              <stop offset="0%" stopColor={disc.base} stopOpacity={0.96} />
              <stop offset="62%" stopColor={disc.base} stopOpacity={0.84} />
              <stop offset="92%" stopColor={disc.base} stopOpacity={0.72} />
              <stop offset="100%" stopColor="rgba(10,12,15,0.88)" stopOpacity={0.95} />
            </radialGradient>
            {procedural.smokePlumes.map((pl, idx) => (
              <radialGradient key={`sm-${idx}`} id={`${safeId}-sm${idx}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={pl.col} stopOpacity={0.68} />
                <stop offset="38%" stopColor={pl.col} stopOpacity={0.42} />
                <stop offset="72%" stopColor={pl.col} stopOpacity={0.14} />
                <stop offset="100%" stopColor={pl.col} stopOpacity={0} />
              </radialGradient>
            ))}
          </>
        )}
        {isLiquid && (
          <>
            <radialGradient id={`${safeId}-shell`} cx="46%" cy="40%" r="56%">
              <stop
                offset="0%"
                stopColor={isClearShell ? "#dfe5ec" : disc.base}
                stopOpacity={isClearShell ? 0.56 : 0.72}
              />
              <stop
                offset="64%"
                stopColor={isClearShell ? "#c4c9cf" : disc.base}
                stopOpacity={isClearShell ? 0.42 : 0.54}
              />
              <stop
                offset="100%"
                stopColor={isClearShell ? "#eef2f6" : disc.base}
                stopOpacity={isClearShell ? 0.68 : 0.82}
              />
            </radialGradient>
            <linearGradient id={`${safeId}-liq`} x1="0" y1="0.46" x2="0" y2="1">
              <stop offset="0%" stopColor={disc.tertiary || disc.secondary} stopOpacity={0.82} />
              <stop offset="12%" stopColor={disc.secondary} stopOpacity={0.86} />
              <stop offset="60%" stopColor={disc.secondary} stopOpacity={0.94} />
              <stop offset="100%" stopColor={disc.secondary} stopOpacity={0.99} />
            </linearGradient>
            <linearGradient id={`${safeId}-liq-depth`} x1="0.1" y1="0.45" x2="0.9" y2="1">
              <stop offset="0%" stopColor="rgba(0,0,0,0.08)" />
              <stop offset="55%" stopColor="rgba(0,0,0,0.34)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0.56)" />
            </linearGradient>
          </>
        )}
        {disc.finish === "metallic" && (
          <linearGradient id={`${safeId}-b`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={disc.base} />
            <stop offset="28%" stopColor={disc.secondary} />
            <stop offset="48%" stopColor="#fff0e0" stopOpacity={0.78} />
            <stop offset="68%" stopColor={disc.base} />
            <stop offset="100%" stopColor={disc.secondary} />
          </linearGradient>
        )}
        {disc.finish === "galaxy" &&
          procedural.clouds.map((cl, idx) => (
            <radialGradient key={idx} id={`${safeId}-g${idx}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={cl.col} stopOpacity={0.72} />
              <stop offset="62%" stopColor={cl.col} stopOpacity={0.22} />
              <stop offset="100%" stopColor={cl.col} stopOpacity={0} />
            </radialGradient>
          ))}
      </defs>
      <g clipPath={`url(#${safeId}-clip)`} opacity={discOpacity}>
        {isLiquid ? (
          <>
            {/* Double-walled translucent acrylic outer shell */}
            <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-shell)`} />

            {/* Gravity-pooled liquid chamber (sloshes independently of disc spin) */}
            <g clipPath={`url(#${safeId}-chamber)`}>
              <g
                className={mini ? undefined : "liquid-slosh"}
                style={mini ? undefined : { animationDelay: sloshDelay }}
              >
                <path
                  d={mini ? miniPoolPath : liquidPoolPath}
                  fill={`url(#${safeId}-liq)`}
                  transform={mini ? "rotate(-12 132 132)" : undefined}
                />
                {!mini && (
                  <>
                    <path d={liquidDepthPath} fill={`url(#${safeId}-liq-depth)`} />
                    {/* Glossy viscous ribbon along the wave crest */}
                    <path
                      d={meniscusWavePath}
                      fill="none"
                      stroke={disc.tertiary || "rgba(255,255,255,0.45)"}
                      strokeWidth={2.2}
                      strokeOpacity={0.42}
                    />
                    <path
                      d={meniscusWavePath}
                      fill="none"
                      stroke="rgba(255,255,255,0.38)"
                      strokeWidth={1.0}
                    />
                    {/* Suspended droplets & trapped air bubbles */}
                    {procedural.droplets.map((dr, idx) => (
                      <g
                        key={`dr-${idx}`}
                        transform={`rotate(${dr.rot} ${dr.cx.toFixed(1)} ${dr.cy.toFixed(1)})`}
                      >
                        <ellipse
                          cx={dr.cx}
                          cy={dr.cy}
                          rx={dr.rx}
                          ry={dr.ry}
                          fill={disc.secondary}
                          opacity={dr.op}
                        />
                        <circle
                          cx={dr.cx - dr.rx * 0.28}
                          cy={dr.cy - dr.ry * 0.28}
                          r={Math.max(0.8, dr.ry * 0.26)}
                          fill="rgba(255,255,255,0.52)"
                        />
                      </g>
                    ))}
                    {procedural.bubbles.map((bb, idx) => (
                      <g key={`bb-${idx}`}>
                        <circle
                          cx={bb.cx}
                          cy={bb.cy}
                          r={bb.r}
                          fill={bb.inPool ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.22)"}
                          stroke="rgba(255,255,255,0.48)"
                          strokeWidth={0.75}
                        />
                        <circle
                          cx={bb.cx - bb.r * 0.3}
                          cy={bb.cy - bb.r * 0.3}
                          r={Math.max(0.5, bb.r * 0.28)}
                          fill="rgba(255,255,255,0.85)"
                        />
                      </g>
                    ))}
                  </>
                )}
                {mini && (
                  <path
                    d={miniWavePath}
                    fill="none"
                    stroke="rgba(255,255,255,0.6)"
                    strokeWidth={3.2}
                    transform="rotate(-12 132 132)"
                  />
                )}
              </g>
            </g>

            {/* Spinning acrylic grooves over the liquid chamber */}
            {!mini && (
              <g className="disc-rotor" style={{ animationDelay: rotorDelay }}>
                {grooveLines}
                <circle
                  cx={c}
                  cy={c}
                  r={104}
                  fill="none"
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth={1.2}
                  strokeDasharray="36 170"
                />
              </g>
            )}

            {/* Sealed double-wall acrylic outer & inner chamber seams */}
            <circle
              cx={c}
              cy={c}
              r={mini ? 120 : 124}
              fill="none"
              stroke="rgba(255,255,255,0.34)"
              strokeWidth={mini ? 3 : 2.1}
            />
            {!mini && (
              <>
                <circle
                  cx={c}
                  cy={c}
                  r={126.5}
                  fill="none"
                  stroke="rgba(255,255,255,0.16)"
                  strokeWidth={0.9}
                />
                <circle
                  cx={c}
                  cy={c}
                  r={50}
                  fill="none"
                  stroke="rgba(255,255,255,0.32)"
                  strokeWidth={1.8}
                />
              </>
            )}
          </>
        ) : mini ? (
          body
        ) : (
          <g className="disc-rotor" style={{ animationDelay: rotorDelay }}>
            {body}
          </g>
        )}
        <circle cx={c} cy={c} r={R} fill={`url(#${safeId}-sheen)`} />
      </g>
      <circle
        cx={c}
        cy={c}
        r={R}
        fill="none"
        stroke={isLiquid ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.18)"}
        strokeWidth={mini ? 2 : 0.9}
      />
      <circle cx={c} cy={c} r={labelR} fill={disc.labelColor} />
      {!mini && (
        <g className="disc-rotor" style={{ animationDelay: rotorDelay }}>
          <circle cx={c} cy={c} r={39} fill="none" stroke="rgba(20,16,12,0.26)" strokeWidth={0.8} />
          <rect x={110} y={112} width={44} height={3} rx={1} fill="rgba(20,16,12,0.40)" />
          <rect x={116} y={119} width={32} height={2} rx={1} fill="rgba(20,16,12,0.28)" />
          <rect x={114} y={149} width={36} height={2} rx={1} fill="rgba(20,16,12,0.34)" />
        </g>
      )}
      <circle cx={c} cy={c} r={mini ? 12 : 5.5} fill="#15120f" />
      {!mini && (
        <circle
          className="disc-hit"
          cx={c}
          cy={c}
          r={R}
          fill="transparent"
          onClick={onHitClick}
        />
      )}
    </svg>
  );
}
