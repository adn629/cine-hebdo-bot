const webhookUrl = process.env.DISCORD_WEBHOOK_CINE;
const geminiKey = process.env.GEMINI_API_KEY;

if (!webhookUrl) throw new Error('Secret DISCORD_WEBHOOK_CINE manquant.');
if (!geminiKey) throw new Error('Secret GEMINI_API_KEY manquant.');

const ALLOCINE_URL = 'https://www.allocine.fr/film/sorties-semaine/';

async function recupererSortiesSemaine() {
  const res = await fetch(ALLOCINE_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'fr-FR,fr;q=0.9'
    }
  });

  if (!res.ok) {
    throw new Error(`Impossible de lire Allociné (HTTP ${res.status}).`);
  }

  const html = await res.text();
  const films = [];

  const jsonLdMatches = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi) || [];
  for (const tag of jsonLdMatches) {
    try {
      const raw = tag.replace(/<\/?script[^>]*>/gi, '').trim();
      const data = JSON.parse(raw);
      const list = Array.isArray(data.itemListElement) ? data.itemListElement : [];
      for (const el of list) {
        const item = el.item || el;
        if (item.name && item.url) {
          films.push({
            titre: String(item.name).trim(),
            url: item.url.startsWith('http') ? item.url : `https://www.allocine.fr${item.url}`,
            resume: item.description ? String(item.description).trim() : ''
          });
        }
      }
    } catch {
      // Ignore les blocs JSON-LD non conformes
    }
  }

  if (films.length === 0) {
    const regex = /<a[^>]+class="meta-title-link"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = regex.exec(html)) !== null && films.length < 15) {
      const href = match[1].trim();
      const titre = match[2].replace(/<[^>]+>/g, '').trim();
      if (titre) {
        films.push({
          titre,
          url: href.startsWith('http') ? href : `https://www.allocine.fr${href}`,
          resume: ''
        });
      }
    }
  }

  const seen = new Set();
  return films.filter((f) => {
    const key = f.titre.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 12);
}

async function formaterAvecGemini(films) {
  const liste = films
    .map((f, i) => `${i + 1}. ${f.titre} | ${f.resume || 'Pas de résumé fourni'} | ${f.url}`)
    .join('\n');

  const prompt = [
    'Tu es un rédacteur cinéma français exigeant.',
    'Voici la liste EXACTE des sorties cinéma de la semaine en France récupérée sur Allociné.',
    'Sélectionne jusqu\'à 8 films les plus notables et rédige une fiche ultra claire.',
    'Règles strictes : ne rien inventer, ne pas ajouter d\'autres films, garder exactement les liens fournis.',
    'Réponds UNIQUEMENT en JSON valide (sans markdown) avec ce format :',
    '{"titre": "🎬 Sorties cinéma de la semaine", "intro": "...", "films": [{"nom": "...", "details": "...", "lien": "..."}]}',
    '',
    'Liste :',
    liste
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2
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
  const films = await recupererSortiesSemaine();
  if (films.length === 0) {
    throw new Error('Aucun film extrait de la page Allociné (la structure HTML a peut-être changé).');
  }

  const selection = await formaterAvecGemini(films);

  const fields = (selection.films || []).slice(0, 8).map((f) => ({
    name: f.nom || 'Film',
    value: `${f.details || 'Sortie de la semaine.'}${f.lien ? `\n[Voir la fiche](${f.lien})` : ''}`.slice(0, 1024),
    inline: false
  }));

  const payload = {
    username: 'Ciné Hebdo FR',
    embeds: [
      {
        title: selection.titre || '🎬 Sorties cinéma de la semaine',
        description: selection.intro || 'Les vraies sorties de la semaine en salles en France.',
        color: 0xe67e22,
        fields,
        footer: { text: 'Source : Allociné • Sorties de la semaine' },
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

  console.log('Récapitulatif des sorties de la semaine envoyé !');
}

run();
