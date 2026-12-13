// Notes Brightspace d'un cours (valeurs de l'utilisateur + note finale si publiée).
// GradeObjectType : 1 numérique, 2 réussite/échec, 3 liste, 4 texte, 7/8 note finale, 9 catégorie.

export async function courseGrades(bs, course) {
  const vals = await bs.get(`/d2l/api/le/${bs.le}/${course.id}/grades/values/myGradeValues/`, { optional: true });
  if (!Array.isArray(vals) || !vals.length) return [];
  const now = new Date().toISOString();
  const rows = [];
  const push = (v, kind) => rows.push({
    id: `grade:${course.id}:${kind === 'final' ? 'final' : v.GradeObjectIdentifier}`,
    course_id: course.id,
    course_name: course.name,
    name: String(v.GradeObjectName || 'Note').trim(),
    kind,
    points_num: v.PointsNumerator ?? null,
    points_den: v.PointsDenominator ?? null,
    weighted_num: v.WeightedNumerator ?? null,
    weighted_den: v.WeightedDenominator ?? null,
    displayed: v.DisplayedGrade ?? null,
    modified_at: v.LastModified || v.ReleasedDate || null,
    removed: false,
    updated_at: now,
  });

  for (const v of vals) {
    const t = v.GradeObjectType;
    if (t === 7 || t === 8) continue;
    if (v.PointsNumerator == null && !v.DisplayedGrade) continue; // pas encore noté
    push(v, t === 9 ? 'category' : t === 4 ? 'text' : 'item');
  }
  const fin = await bs.get(`/d2l/api/le/${bs.le}/${course.id}/grades/final/values/myGradeValue`, { optional: true });
  if (fin && (fin.PointsNumerator != null || fin.DisplayedGrade)) push(fin, 'final');
  return rows;
}
