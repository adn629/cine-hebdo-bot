const webhookUrl = process.env.DISCORD_WEBHOOK_CINE;
const geminiKey = process.env.GEMINI_API_KEY;

if (!webhookUrl) throw new Error('Secret DISCORD_WEBHOOK_CINE manquant.');
if (!geminiKey) throw new Error('Secret GEMINI_API_KEY manquant.');

// Flux RSS publics cinéma français (aucune clé API requise)
const RSS_FEEDS = [
  'https://www.premiere.fr/rss/cinema',
  'https://www.ecranlarge.com/films/feed'
];

// Extraction simple des titres, liens et descriptions depuis le XML du flux RSS
function parseRssItems(xml, maxItems = 10) {
  const items = [];
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];

  for (const block of blocks.slice(0, maxItems)) {
    const titleMatch = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const linkMatch = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i);
    const descMatch = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);

    const title = (titleMatch?.[1] || '').replace(/<[^>]+>/g, '').trim();
    const link = (linkMatch?.[1] || '').trim();
    const desc = (descMatch?.[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

    if (title) {
      items.push({ title, link, desc: desc.slice(0, 220) });
    }
  }
  return items;
}

async function recupererActualitesCine() {
  const allItems = [];
  for (const feedUrl of RSS_FEEDS) {
    try {
      const res = await fetch(feedUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CineHebdoBot/1.0)' }
      });
      if (res.ok) {
        const xml = await res.text();
        allItems.push(...parseRssItems(xml, 10));
      }
    } catch (err) {
      console.warn(`Flux ignoré (${feedUrl}) : ${err.message}`);
    }
  }
  return allItems;
}

async function formaterAvecGemini(articles) {
  const listeTexte = articles
    .map((a, i) => `${i + 1}. ${a.title} | ${a.desc} | ${a.link}`)
    .join('\n');

  const prompt = [
    'Tu es un rédacteur cinéma concis et fiable.',
    'À partir UNIQUEMENT des articles RSS ci-dessous, sélectionne les 5 à 7 infos / sorties cinéma les plus intéressantes de la semaine en France.',
    'Ne rien inventer qui ne soit pas dans la liste. Ignore les pubs ou hors-sujets.',
    'Réponds UNIQUEMENT avec un objet JSON valide (sans markdown) avec ce format exact :',
    '{"titre": "🎬 Sorties & Actus Cinéma de la semaine", "resume": "...", "films": [{"nom": "...", "details": "...", "lien": "..."}]}',
    '',
    'Articles RSS :',
    listeTexte
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.3
      }
    })
  });

  if (!res.ok) {
    throw new Error(`Erreur Gemini ${res.status}: ${await res.text()}`);
  }

  const data = await res.json();
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Réponse Gemini vide.');

  return JSON.parse(rawText);
}

async function run() {
  const articles = await recupererActualitesCine();
  if (articles.length === 0) {
    throw new Error('Aucun article RSS cinéma récupéré.');
  }

  const selection = await formaterAvecGemini(articles);

  const fields = (selection.films || []).slice(0, 7).map((f) => ({
    name: f.nom || 'Film / Actu',
    value: `${f.details || ''}${f.lien ? `\n[Lire l'article](${f.lien})` : ''}`.slice(0, 1024),
    inline: false
  }));

  const payload = {
    username: 'Ciné Hebdo FR',
    embeds: [
      {
        title: selection.titre || '🎬 Sorties & Actus Cinéma de la semaine',
        description: selection.resume || 'Sélection hebdomadaire issue des flux cinéma français.',
        color: 0xe67e22,
        fields,
        timestamp: new Date().toISOString()
      }
    ]
  };

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    throw new Error(`Erreur Discord ${res.status}: ${await res.text()}`);
  }

  console.log('Récapitulatif cinéma envoyé avec succès !');
}

run();
