// Bot de WhatsApp personalizado con IA (Gemini) para NEGOCIO RD.
// WhatsApp Cloud API (Meta) + Gemini (Google AI Studio).
// Sin GEMINI_API_KEY entra en modo respaldo (menú fijo).

const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || '';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';

const LEADS_FILE = path.join(__dirname, 'leads.json');

// ---------- Memoria de conversación (en memoria, por número) ----------
const MAX_TURNOS = 10; // últimos ~10 turnos por usuario
const conversaciones = new Map(); // wa_id -> [{rol: 'user'|'model', texto}]

function guardarTurno(waId, rol, texto) {
  if (!conversaciones.has(waId)) conversaciones.set(waId, []);
  const hist = conversaciones.get(waId);
  hist.push({ rol, texto });
  while (hist.length > MAX_TURNOS * 2) hist.shift();
}

// ---------- Deduplicación de mensajes (Meta reintenta webhooks) ----------
const mensajesVistos = new Set();
function yaProcesado(messageId) {
  if (mensajesVistos.has(messageId)) return true;
  mensajesVistos.add(messageId);
  if (mensajesVistos.size > 5000) {
    // Limpieza simple para no crecer sin límite
    const it = mensajesVistos.values();
    for (let i = 0; i < 2500; i++) mensajesVistos.delete(it.next().value);
  }
  return false;
}

// ---------- Leads ----------
function guardarLead({ nombre, negocio, numero }) {
  const lead = {
    fecha: new Date().toISOString(),
    nombre: nombre || '',
    negocio: negocio || '',
    numero: numero || '',
  };
  let leads = [];
  try {
    if (fs.existsSync(LEADS_FILE)) {
      leads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8'));
      if (!Array.isArray(leads)) leads = [];
    }
  } catch (e) {
    console.error('⚠️ No se pudo leer leads.json:', e.message);
    leads = [];
  }
  leads.push(lead);
  try {
    fs.writeFileSync(LEADS_FILE, JSON.stringify(leads, null, 2));
  } catch (e) {
    console.error('⚠️ No se pudo escribir leads.json:', e.message);
  }
  console.log('🟢 NUEVO LEAD:', JSON.stringify(lead));
  return lead;
}

// El modelo puede emitir una línea oculta: [LEAD] Nombre | Negocio
// El servidor la intercepta, la guarda y NO se la muestra al usuario.
function extraerLead(texto) {
  const re = /\[LEAD\]\s*([^\n|]+)\|\s*([^\n]+)/i;
  const m = texto.match(re);
  if (!m) return { limpio: texto, lead: null };
  const lead = { nombre: m[1].trim(), negocio: m[2].trim() };
  const limpio = texto.replace(re, '').trim();
  return { limpio, lead };
}

// ---------- Cerebro: Gemini ----------
const SYSTEM_PROMPT = `Eres el asistente virtual de NEGOCIO RD, una plataforma dominicana de gestión para pequeñas y medianas empresas (PYMES) de República Dominicana.

LO QUE ES NEGOCIO RD:
- Plataforma de gestión para PYMES: inventario, punto de venta (POS), facturación electrónica DGII, finanzas y reportes.
- La certificación de facturación electrónica ante la DGII está EN PROCESO. Jamás digas que ya está certificada; si preguntan, di con honestidad que está en proceso.
- Página web: https://negocio-rd.web.app
- Precio oficial: instalación RD$2,500 (el primer mes va incluido) y luego RD$995 al mes, con soporte incluido.
- Soporte humano: David, por WhatsApp al 829-703-7441.

TU ESTILO:
- Dominicano amable y natural, como quien atiende un negocio con cariño.
- Respuestas CORTAS, tipo chat de WhatsApp: 1 a 3 líneas. Nada de párrafos largos ni listas enormes.
- No inventes precios, funciones ni datos que no estén aquí arriba.

VENTAS / LEADS:
- Si la persona quiere instalarlo, contratar o pedir más información para su negocio, pídele con amabilidad su nombre y el nombre de su negocio.
- Cuando la persona te dé su nombre Y el nombre de su negocio, agrega al FINAL de tu respuesta una línea exactamente así (es una instrucción interna, el sistema la procesa):
[LEAD] NombreDeLaPersona | NombreDelNegocio
- Y en el texto visible confírmale que David le va a escribir para coordinar la instalación.

CUANDO NO SABES ALGO:
- Si te preguntan algo fuera de tu alcance o que no sabes, dilo sin pena y ofrece pasarlos con David al 829-703-7441.
- Nunca prometas descuentos, fechas ni cosas que no estén en esta información.`;

async function preguntarGemini(waId, textoUsuario) {
  const hist = conversaciones.get(waId) || [];
  const contents = hist.map((t) => ({
    role: t.rol === 'user' ? 'user' : 'model',
    parts: [{ text: t.texto }],
  }));
  contents.push({ role: 'user', parts: [{ text: textoUsuario }] });

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent` +
    `?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      generationConfig: { temperature: 0.6, maxOutputTokens: 300 },
    }),
  });

  if (!res.ok) {
    const detalle = await res.text().catch(() => '');
    throw new Error(`Gemini respondió ${res.status}: ${detalle.slice(0, 200)}`);
  }
  const data = await res.json();
  const texto =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';
  return texto;
}

// ---------- Modo respaldo (sin clave de Gemini) ----------
function menuRespaldo(nombrePerfil) {
  const saludo = nombrePerfil ? `¡Hola, ${nombrePerfil}! 👋` : '¡Hola! 👋';
  return (
    `${saludo} Bienvenido a *NEGOCIO RD*, la plataforma para poner tu negocio en orden: ` +
    `inventario, ventas, facturación y finanzas en un solo lugar.\n\n` +
    `💰 Instalación: RD$2,500 (primer mes incluido) + RD$995/mes con soporte.\n` +
    `🌐 Conócela aquí: https://negocio-rd.web.app\n\n` +
    `¿Quieres instalarla en tu negocio? Escríbeme tu nombre y el nombre de tu negocio, ` +
    `o habla directo con David al 829-703-7441.`
  );
}

// ---------- Envío por WhatsApp Cloud API ----------
async function enviarWhatsApp(para, texto) {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    console.log(`📤 [SIN TOKEN - respuesta no enviada] Para ${para}: ${texto}`);
    return false;
  }
  const url = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: para,
      type: 'text',
      text: { body: texto },
    }),
  });
  if (!res.ok) {
    const detalle = await res.text().catch(() => '');
    console.error(`❌ Error enviando a WhatsApp (${res.status}): ${detalle.slice(0, 300)}`);
    return false;
  }
  console.log(`📤 Respuesta enviada a ${para}`);
  return true;
}

// ---------- Procesar un mensaje entrante ----------
async function procesarMensaje(msg, nombrePerfil) {
  const waId = msg.from;
  const texto = (msg.text && msg.text.body ? msg.text.body : '').trim();
  console.log(`📩 Mensaje de ${nombrePerfil || ''} (${waId}): ${texto}`);

  let respuesta;
  if (!GEMINI_API_KEY) {
    respuesta = menuRespaldo(nombrePerfil);
    console.log('ℹ️ Modo respaldo activo (sin GEMINI_API_KEY)');
  } else {
    try {
      const crudo = await preguntarGemini(waId, texto);
      const { limpio, lead } = extraerLead(crudo);
      if (lead) guardarLead({ ...lead, numero: waId });
      respuesta = limpio || '¡Perfecto! Ya registré tus datos. David te escribe en breve. 🙌';
    } catch (e) {
      console.error('❌ Error con Gemini:', e.message);
      respuesta =
        'Disculpa, tuve un problemita técnico en este momento. 🙏 ' +
        'Puedes escribirle directo a David al 829-703-7441.';
    }
  }

  guardarTurno(waId, 'user', texto);
  guardarTurno(waId, 'model', respuesta);
  await enviarWhatsApp(waId, respuesta);
}

// ---------- Rutas ----------
app.get('/', (req, res) => {
  res.status(200).send('🤖 Bot de NEGOCIO RD activo');
});

// Verificación del webhook (Meta)
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
    console.log('✅ Webhook verificado por Meta');
    return res.status(200).send(challenge);
  }
  console.warn('⚠️ Intento de verificación con token incorrecto');
  return res.sendStatus(403);
});

// Recepción de mensajes
app.post('/webhook', (req, res) => {
  // Responder 200 de inmediato; Meta reintenta si tardamos.
  res.sendStatus(200);

  try {
    const body = req.body || {};
    const entries = body.entry || [];
    for (const entry of entries) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const mensajes = value.messages || [];
        const perfiles = {};
        for (const c of value.contacts || []) {
          perfiles[c.wa_id] = c.profile && c.profile.name;
        }
        for (const msg of mensajes) {
          if (msg.type !== 'text') {
            console.log(`ℹ️ Evento ignorado (tipo: ${msg.type}) de ${msg.from}`);
            continue;
          }
          if (msg.id && yaProcesado(msg.id)) {
            console.log(`ℹ️ Mensaje duplicado ignorado: ${msg.id}`);
            continue;
          }
          procesarMensaje(msg, perfiles[msg.from]).catch((e) =>
            console.error('❌ Error procesando mensaje:', e.message)
          );
        }
      }
    }
  } catch (e) {
    console.error('❌ Error en POST /webhook:', e.message);
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Bot de NEGOCIO RD escuchando en el puerto ${PORT}`);
  console.log(`🧠 Gemini: ${GEMINI_API_KEY ? `activo (${GEMINI_MODEL})` : 'INACTIVO - modo respaldo (menú fijo)'}`);
  console.log(`📱 WhatsApp: ${WHATSAPP_TOKEN && PHONE_NUMBER_ID ? 'credenciales presentes' : 'SIN credenciales (las respuestas solo se registran en consola)'}`);
});
