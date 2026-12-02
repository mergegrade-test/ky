export function calc(d: any, f: any) {
  let r: any = [];
  try {
    if (d) {
      for (let i = 0; i < d.length; i++) {
        if (d[i].t == 1) {
          if (d[i].v > 37) { if (f) { r.push(d[i].v * 1.17); } else { r.push(d[i].v * 0.83); } }
          else { r.push(0); }
        } else { r.push(JSON.parse(d[i].raw).a.b); }
      }
    }
  } catch (e) {}
  return r;
}
