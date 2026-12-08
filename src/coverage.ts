/**
 * Para qué sirven las pruebas end-to-end, por áreas: se muestra en el resumen de cada ejecución junto a los resultados, para saber qué se prueba y qué no.
 * Solo datos (los lee el script del resumen). Un fichero de pruebas que no está en ningún área sale como "Sin clasificar": añádelo aquí.
 * `pending` es lo que NO se prueba todavía: quita una línea cuando exista su prueba.
 */
export interface Area {
  name: string;
  /** De qué trata el área, en una frase. */
  about: string;
  /** Los ficheros de pruebas (en tests/) que pertenecen al área; vacío si aún no hay nada probado. */
  files: string[];
  pending: string[];
}

export const AREAS: Area[] = [
  {
    name: "Acceso y sesiones",
    about: "Quien no ha iniciado sesión no llega a nada, se pide el segundo factor, cerrar sesión termina la sesión; el alta de cuenta, la recuperación y el cambio de contraseña, y la invitación a un compañero del equipo funcionan.",
    files: ["login.spec.ts", "accounts.spec.ts", "security.spec.ts"],
    pending: [],
  },
  {
    name: "Roles y permisos",
    about: "Qué ve cada rol en el backoffice y qué le rechaza la API, por pantalla y yendo directo a la dirección; la puerta de todos los endpoints del contrato (sin token, sin permisos, cliente en el backoffice); dar y quitar roles.",
    files: ["rbac.spec.ts", "endpoints.spec.ts"],
    pending: [],
  },
  {
    name: "Privacidad: los datos de cada persona",
    about: "Un cliente solo llega a sus datos; puede llevarse una copia y borrar su cuenta; tras el borrado no queda nada suyo escrito.",
    files: ["isolation.spec.ts", "personal-data.spec.ts", "erasure-traces.spec.ts", "images.spec.ts"],
    pending: [],
  },
  {
    name: "Documentos legales",
    about: "Términos, privacidad, cookies y reembolsos: quién los gestiona, que lo publicado es público e inmutable y que cada persona debe aceptar cada versión nueva.",
    files: ["policies.global.ts", "legal.global.ts"],
    pending: [],
  },
  {
    name: "Diseño, corte y descarga",
    about: "De una descripción a un diseño, el reparto de corte sobre los tableros de la persona, el DXF de pago y los proyectos guardados con su límite.",
    files: ["design.spec.ts", "downloads.spec.ts", "ai.spec.ts", "refusals.spec.ts"],
    pending: [],
  },
  {
    name: "Planes, pagos y límites",
    about: "Cambio de plan y compra de créditos con tarjeta simulada (aceptada y rechazada), descargas de pago, límites del plan y precios editados en el backoffice. Contra el Sandbox de Paddle: suscripciones y pagos únicos, avisos firmados, reembolsos, subidas y bajadas de plan, paso a FREE y sus errores.",
    files: ["plans.spec.ts", "accounting.spec.ts", "payments.global.ts"],
    pending: [],
  },
  {
    name: "Tableros y proveedores",
    about: "Colecciones propias, importación de listas de precios, proveedores propios y catálogo de proveedores publicado desde el backoffice.",
    files: ["boards.spec.ts"],
    pending: [],
  },
  {
    name: "Operación del backoffice",
    about: "Modo mantenimiento, bloqueo de cuentas, guardarraíles, prompts y modelos de IA, cierre del registro y cifras del panel.",
    files: ["operations.spec.ts", "admin-screens.spec.ts", "backups.spec.ts", "backups.global.ts", "phrases.spec.ts"],
    pending: [],
  },
  {
    name: "Web pública",
    about: "El sitio de marketing: carga sin errores, muestra los precios del catálogo, enlaza a la app según el entorno y publica las páginas legales.",
    files: ["web.spec.ts"],
    pending: [],
  },
  {
    name: "Lo que depende del tiempo",
    about: "Con el reloj del backend adelantado y la purga nocturna cada pocos segundos: el mes de los créditos, el mantenimiento programado, la retención de datos y la sesión de la persona.",
    files: ["time.spec.ts", "session.global.ts", "retention.global.ts"],
    pending: [],
  },
];
