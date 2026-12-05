// Fichas por defecto de Registros ZX. La administración puede sobrescribirlas
// o crear tipos nuevos desde el panel (tabla wiki_templates).
const f = (key, label) => ({ key, label });

const BUILTIN_KINDS = { personaje: "Personaje", evento: "Evento", lugar: "Lugar", lore: "Lore" };

const DEFAULT_TEMPLATES = {
  vida_real: {
    personaje: [f("nombreCompleto", "Nombre completo"), f("nacimiento", "Fecha de nacimiento"), f("fallecimiento", "Fecha de fallecimiento"), f("edad", "Edad"), f("nacionalidad", "Nacionalidad"), f("profesion", "Profesión / ocupación"), f("lugar", "Lugar de origen")],
    evento: [f("fecha", "Fecha del evento"), f("lugar", "Lugar"), f("participantes", "Participantes"), f("resultado", "Resultado / consecuencias")],
    lugar: [f("ubicacion", "Ubicación"), f("fundacion", "Fundación / año"), f("geografia", "Geografía"), f("poblacion", "Población")],
    lore: []
  },
  omegaverse: {
    personaje: [f("nombreCompleto", "Nombre completo"), f("anioNacimiento", "Año de nacimiento (calendario ficticio)"), f("casta", "Casta / jerarquía"), f("aroma", "Aroma"), f("compatibilidad", "Compatibilidad del lazo"), f("marca", "Estado de la marca"), f("ciclo", "Ciclo (celos / rut)"), f("manada", "Manada / pack"), f("pareja", "Pareja o lazo destinado"), f("descendencia", "Descendencia")],
    evento: [f("anio", "Año / fecha del universo"), f("dinastia", "Dinastía"), f("lugar", "Lugar"), f("participantes", "Personajes involucrados"), f("resultado", "Consecuencias")],
    lugar: [f("region", "Región / territorio"), f("dinastia", "Dinastía dominante"), f("fundacion", "Fundación"), f("manadas", "Manadas asociadas")],
    lore: []
  }
};

module.exports = { BUILTIN_KINDS, DEFAULT_TEMPLATES };
