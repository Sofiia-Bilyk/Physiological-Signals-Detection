// Small symmetric eigensolver for RGB covariance. Columns of V are axes.
const dot = (x: number[], y: number[]) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
};
const combine = (w: number[], a: number[][]) =>
  a[0].map((_, i) => w.reduce((s, v, j) => s + v * a[j][i], 0));
function eigen(rows: number[][]) {
  const a = rows.map((x) => rows.map((y) => dot(x, y) / x.length));
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let step = 0; step < 24; step++) {
    let p = 0,
      q = 1;
    for (const [i, j] of [
      [0, 2],
      [1, 2],
    ])
      if (Math.abs(a[i][j]) > Math.abs(a[p][q])) {
        p = i;
        q = j;
      }
    if (Math.abs(a[p][q]) < 1e-15) break;
    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]),
      c = Math.cos(theta),
      s = Math.sin(theta);
    function rotate(row: number[]) {
      const x = row[p],
        y = row[q];
      row[p] = c * x - s * y;
      row[q] = s * x + c * y;
    }
    a.forEach(rotate);
    v.forEach(rotate);
    for (let i = 0; i < 3; i++) {
      const x = a[p][i],
        y = a[q][i];
      a[p][i] = c * x - s * y;
      a[q][i] = s * x + c * y;
    }
  }
  return [0, 1, 2]
    .map((i) => ({ power: a[i][i], vector: v.map((row) => row[i]) }))
    .sort((a, b) => b.power - a.power);
}

// Each algorithm can contribute at most one vote per anatomical region.
export function projections(rgb: number[][]) {
  const avg = rgb.map((x) => x.reduce((a, b) => a + b, 0) / x.length);
  const centered = rgb.map((x, i) => x.map((v) => v / avg[i] - 1));
  const rawAxis = eigen(rgb)[0].vector;
  const intensity = combine(rawAxis, rgb);
  const lgi = rgb[1].map((v, i) => (v - intensity[i] * rawAxis[1]) / avg[1]);
  const axes = eigen(centered).filter((a) => a.power > 1e-14);
  const pca = axes.map((a) => combine(a.vector, centered));
  const white = pca.map((x, j) => x.map((v) => v / Math.sqrt(axes[j].power)));
  const basis: number[][] = [],
    ica: number[][] = [];
  // Deflationary FastICA, tanh nonlinearity, deterministic initialization.
  for (let j = 0; j < white.length; j++) {
    let w: number[] = white.map((_, i) => (i === j ? 1 : 0.15));
    let converged = false;
    for (let it = 0; it < 40; it++) {
      const g = combine(w, white).map(Math.tanh);
      const dg = g.length - dot(g, g);
      const u = white.map((row, i) => dot(g, row) - dg * w[i]);
      for (const b of basis) {
        const projection = dot(b, u);
        b.forEach((v, i) => (u[i] -= projection * v));
      }
      const length = Math.sqrt(dot(u, u));
      if (length < 1e-10) break;
      const next = u.map((v) => v / length);
      const delta = Math.abs(1 - Math.abs(dot(next, w)));
      w = next;
      if (delta < 1e-5) {
        converged = true;
        break;
      }
    }
    if (!converged) continue;
    basis.push(w);
    // Back-project each source at its observed RGB amplitude.
    const scale = Math.sqrt(
      w.reduce((s, x, i) => s + x * x * axes[i].power, 0),
    );
    ica.push(combine(w, white).map((x) => x * scale));
  }
  return { LGI: [lgi], PCA: pca, ICA: ica };
}

// Regularized least squares on measured nuisance traces. No candidate
// frequency is used to tune this regression. The artifact veto remains active.
export function compensate(rgb: number[][], nuisance: number[][]) {
  const basis: number[][] = [];
  for (const x of nuisance) {
    const u = x.slice();
    for (const b of basis) {
      const factor = dot(u, b);
      for (let i = 0; i < u.length; i++) u[i] -= factor * b[i];
    }
    const len = Math.sqrt(dot(u, u));
    if (len > 0.1 * Math.sqrt(u.length)) basis.push(u.map((v) => v / len));
  }
  return rgb.map((row) => {
    const y = row.slice();
    for (const b of basis) {
      const beta = dot(y, b) / 1.25;
      for (let i = 0; i < y.length; i++) y[i] -= beta * b[i];
    }
    return y;
  });
}
