/** 编辑器与 DOCX 共用。字号、段前和段后单位为 pt，行距为倍数。 */
export function academicStyle(role: unknown) {
  switch (role) {
    case 'title': return { font: 'SimHei', size: 22, before: 0, after: 12, line: 1.5 }
    case 'h1': return { font: 'SimHei', size: 16, before: 12, after: 6, line: 1.5 }
    case 'h2': return { font: 'SimHei', size: 14, before: 9, after: 6, line: 1.5 }
    case 'h3': return { font: 'SimHei', size: 12, before: 6, after: 3, line: 1.5 }
    case 'body': return { font: 'SimSun', size: 12, before: 0, after: 6, line: 1.5 }
    case 'table': return { font: 'SimSun', size: 10.5, before: 0, after: 0, line: 1.5 }
    default: return undefined
  }
}
