// English / Portuguese for the app's own text. The English text is the key:
// t("Nearby") -> "Perto" in Portuguese; t("{n} min walk", { n: 4 }) fills in values.
// Portuguese is the default; the user's choice (the PT | EN button) is kept in
// localStorage. Pure apart from that storage.

let lang = "en";
const listeners = new Set();

export function detectLang(saved) {
  return saved === "en" ? "en" : "pt";
}

export function initLang() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("lang")); } catch { /* none */ }
  setLang(detectLang(saved), { save: false });
  return lang;
}

export function setLang(l, { save = true } = {}) {
  lang = l === "pt" ? "pt" : "en";
  if (save) { try { localStorage.setItem("lang", JSON.stringify(lang)); } catch { /* private mode */ } }
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  for (const f of listeners) f(lang);
}
export const getLang = () => lang;
export const onLang = (f) => listeners.add(f);

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s);
/** Translate (Portuguese when chosen and known; English otherwise), then fill {values}. */
export function t(en, vars) {
  return fill(lang === "pt" && PT[en] != null ? PT[en] : en, vars);
}
/** Singular/plural: tn(n, "{n} stop away", "{n} stops away") */
export const tn = (n, one, many, vars = {}) => t(n === 1 ? one : many, { n, ...vars });

export const MONTHS = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  pt: ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"],
};
export const months = () => MONTHS[lang];

export const PT = {
  "Live · {time}": "Em direto · {time}",
  "Metro station": "Estação de metro",
  "Unir stop": "Paragem Unir",
  "STCP stop": "Paragem STCP",
  "then {time}": "depois {time}",
  "Ask anything…": "Pergunte o que quiser…",
  "Next bus near me?": "Próximo autocarro perto de mim?",
  "Ask the assistant": "Perguntar ao assistente",
  "How do I get to the airport?": "Como vou para o aeroporto?",
  "See what's leaving from the stops around you.": "Veja o que parte das paragens à sua volta.",
  "or type an address": "ou escreva uma morada",
  "Near you": "Perto de si",
  "Next departures near you": "Próximas partidas perto de si",
  "No departures from stops within 600 m in the next hours.": "Sem partidas nas paragens a menos de 600 m nas próximas horas.",
  "STCP buses": "Autocarros STCP",
  "Next departures": "Próximas partidas",
  // tabs, header, status
  "Nearby": "Perto",
  "Trip": "Viagem",
  "Ask": "Perguntar",
  "Lines": "Linhas",
  "Map": "Mapa",
  "Back": "Voltar",
  "Sections": "Secções",
  "Search line or stop": "Procurar linha ou paragem",
  "Loading…": "A carregar…",
  "Language": "Idioma",
  "{n} buses live · updated {time}": "{n} autocarros em direto · atualizado às {time}",
  "{n} bus live · updated {time}": "{n} autocarro em direto · atualizado às {time}",
  "Live data unavailable ({error}), retrying…": "Dados em direto indisponíveis ({error}), a tentar de novo…",
  "Bike & scooter spots unavailable right now ({error}), retrying…": "Pontos de bicicletas e trotinetes indisponíveis ({error}), a tentar de novo…",

  // common bits
  "now": "agora",
  "min": "min",
  "{n} min walk": "{n} min a pé",
  "{n} s ago": "há {n} s",
  "{n} min ago": "há {n} min",
  "Live GPS position": "Posição GPS em direto",
  "arriving": "a chegar",
  "{n} stop away": "a {n} paragem",
  "{n} stops away": "a {n} paragens",
  "last signal {ago}": "último sinal {ago}",
  "No live buses heading here right now": "Nenhum autocarro em direto a caminho agora",
  "lines {list}": "linhas {list}",
  "timetable": "horário",
  "Metro": "Metro",
  "Unir": "Unir",
  "Stop {code} · zone {zone}": "Paragem {code} · zona {zone}",
  "Metro station · zone {zone}": "Estação de Metro · zona {zone}",
  "Unir stop {code}": "Paragem Unir {code}",
  " · zone {zone}": " · zona {zone}",
  "{walk} from you": "{walk} de si",
  "{walk} from your spot": "{walk} do local escolhido",
  "Remove from favourites": "Remover dos favoritos",
  "Add to favourites": "Adicionar aos favoritos",
  "Directions to here": "Direções até aqui",
  "Directions from here": "Direções a partir daqui",
  "Show on map": "Ver no mapa",
  "Next departures · timetable": "Próximas partidas · horário",
  "No more departures today.": "Não há mais partidas hoje.",
  "Loading timetable…": "A carregar o horário…",
  "Timetable unavailable ({error})": "Horário indisponível ({error})",
  "Metro times are from the published timetable; there is no live Metro data.": "Os horários do Metro são os publicados; não há dados do Metro em direto.",
  "Unir timetable unavailable right now ({error})": "Horário Unir indisponível de momento ({error})",
  "No more Unir departures today.": "Não há mais partidas Unir hoje.",
  "Unir times are from the published timetable (AMP, paragens.amp.pt); Unir has no live bus positions. The trip planner covers STCP and Metro only.": "Os horários Unir são os publicados (AMP, paragens.amp.pt); a Unir não tem posições dos autocarros em direto. O planeador de viagens só inclui STCP e Metro.",

  // nearby
  "Go home": "Ir para casa",
  "Plan a trip": "Planear viagem",
  "See the buses coming to stops around you.": "Veja os autocarros a chegar às paragens à sua volta.",
  "Use my location": "Usar a minha localização",
  "Enter an address": "Escrever uma morada",
  "Or search for a line or stop above.": "Ou procure uma linha ou paragem acima.",
  "Favourite stops": "Paragens favoritas",
  "Near {place}": "Perto de {place}",
  "the spot you picked": "o local escolhido",
  "Near you (GPS ±{m} m)": "Perto de si (GPS ±{m} m)",
  "Change": "Alterar",
  "Leaving near you": "A partir perto de si",
  "No live buses heading to stops within 600 m right now.": "Nenhum autocarro em direto a caminho de paragens a menos de 600 m.",
  "Closest stops": "Paragens mais próximas",
  "No STCP, Metro or Unir stops within 900 m of this location.": "Nenhuma paragem STCP, Metro ou Unir a menos de 900 m deste local.",
  "= live GPS position. Times are estimates. Not every bus reports its position.": "= posição GPS em direto. Os tempos são estimativas. Nem todos os autocarros enviam a posição.",
  "at {stop}": "em {stop}",
  "next one arrives before you can walk there": "o próximo chega antes de conseguir lá chegar a pé",
  "then {n} min": "depois {n} min",

  // lines
  "{n} live": "{n} em direto",
  "no live buses": "sem autocarros em direto",
  "Metro · timetable": "Metro · horário",
  "Running now · {n} bus lines": "Em circulação · {n} linhas de autocarro",
  "No buses are reporting right now.": "Nenhum autocarro está a enviar posição agora.",
  "No live buses right now": "Sem autocarros em direto agora",
  "Night lines (M) and some lines don't report live positions.": "As linhas noturnas (M) e algumas linhas não enviam posições em direto.",

  // stop
  "Unknown stop.": "Paragem desconhecida.",
  "Live arrivals": "Chegadas em direto",
  "No tracked buses heading here right now.": "Nenhum autocarro seguido a caminho agora.",
  "Lines at this stop": "Linhas nesta paragem",
  "not live": "sem direto",
  "Times are estimates from live GPS and scheduled travel times. Not every bus reports its position.": "Os tempos são estimativas a partir do GPS em direto e dos tempos de viagem previstos. Nem todos os autocarros enviam a posição.",

  // line
  "Unknown line.": "Linha desconhecida.",
  "No route data for this line.": "Sem dados de percurso para esta linha.",
  "Bus {id} · {ago}": "Autocarro {id} · {ago}",
  "Metro do Porto · timetable only (no live positions)": "Metro do Porto · só horário (sem posições em direto)",
  "{n} bus live on this line · {k} in this direction": "{n} autocarro em direto nesta linha · {k} neste sentido",
  "{n} buses live on this line · {k} in this direction": "{n} autocarros em direto nesta linha · {k} neste sentido",
  "Towards {head}": "Sentido {head}",

  // bus
  "Bus {id} is not reporting right now.": "O autocarro {id} não está a enviar posição agora.",
  "Bus {id}": "Autocarro {id}",
  "position {ago}": "posição {ago}",
  "Next stops": "Próximas paragens",
  "Couldn't place this bus on its route.": "Não foi possível colocar este autocarro no percurso.",
  "Line {line}": "Linha {line}",

  // search & place
  "Nothing matches “{q}”.": "Nada corresponde a “{q}”.",
  "Stops": "Paragens",
  "Addresses": "Moradas",
  "Searching addresses…": "A procurar moradas…",
  "Address search unavailable right now.": "Pesquisa de moradas indisponível de momento.",
  "Set your location": "Definir a sua localização",
  "Type a street, address or place. We'll show buses near it.": "Escreva uma rua, morada ou local. Mostramos os autocarros perto.",
  "e.g. Rua de Santa Catarina 100": "ex.: Rua de Santa Catarina 100",
  "Address": "Morada",
  "Use GPS": "Usar GPS",
  "Pick on map": "Escolher no mapa",
  "Recent places": "Locais recentes",
  "clear": "limpar",

  // location messages
  "This browser can't share your location.": "Este navegador não consegue partilhar a sua localização.",
  "Tap the map or a stop to set your location": "Toque no mapa ou numa paragem para definir a sua localização",
  "Tap the map or a stop to choose the start": "Toque no mapa ou numa paragem para escolher a partida",
  "Tap the map or a stop to choose the destination": "Toque no mapa ou numa paragem para escolher o destino",
  "Tap the map or a stop to choose a place": "Toque no mapa ou numa paragem para escolher um local",
  "Loading live buses…": "A carregar autocarros em direto…",
  "Searching…": "A procurar…",
  "No addresses found in the Porto area for “{q}”.": "Nenhuma morada encontrada na área do Porto para “{q}”.",
  "Finding your location…": "A procurar a sua localização…",
  "Your device reports a position {km} km from Porto (±{acc}). Without GPS, browsers guess from your IP address, which often points to Lisbon. Enter your address or pick your spot on the map instead.": "O seu dispositivo indica uma posição a {km} km do Porto (±{acc}). Sem GPS, os navegadores adivinham pelo endereço IP, que muitas vezes aponta para Lisboa. Escreva a sua morada ou escolha o local no mapa.",
  "Your location is rough (±{acc}), probably guessed from your network. Enter your address for better results.": "A sua localização é aproximada (±{acc}), provavelmente adivinhada pela rede. Escreva a sua morada para melhores resultados.",
  "Location permission was denied. You can enter your address instead.": "A permissão de localização foi recusada. Pode escrever a sua morada.",
  "Couldn't get your location ({error}).": "Não foi possível obter a sua localização ({error}).",
  "Switch to English": "Mudar para inglês",
  "Switch to Portuguese": "Mudar para português",
  "Bikes & scooters": "Bicicletas e trotinetes",
  "Show bike and scooter sharing spots": "Mostrar pontos de bicicletas e trotinetes partilhadas",
  "{n} bike/scooter parked": "{n} bicicleta/trotinete estacionada",
  "{n} bikes/scooters parked": "{n} bicicletas/trotinetes estacionadas",

  // trip planner
  "My location": "A minha localização",
  "My location ({label})": "A minha localização ({label})",
  "Unknown place": "Local desconhecido",
  "Timetables from {month} {year}; times may have changed.": "Horários de {month} de {year}; os horários podem ter mudado.",
  "Leave at {time}": "Sair às {time}",
  "Leave now": "Sair agora",
  "Leave in {n} min": "Sair daqui a {n} min",
  "bus {n} min late": "autocarro {n} min atrasado",
  "bus {n} min early": "autocarro {n} min adiantado",
  "bus on time": "autocarro a horas",
  "{n} change": "{n} transbordo",
  "{n} changes": "{n} transbordos",
  "direct": "direto",
  "walk only": "só a pé",
  "{d} walk": "{d} a pé",
  "Fastest": "Mais rápida",
  "Fewest changes": "Menos transbordos",
  "Least walking": "Menos a pé",
  "When": "Quando",
  "Depart at": "Partir às",
  "Arrive by": "Chegar até",
  "Date and time": "Data e hora",
  "Add": "Adicionar",
  "Save a place (Home, Work…)": "Guardar um local (Casa, Trabalho…)",
  "From": "De",
  "To": "Para",
  "Choose start": "Escolher partida",
  "Where to?": "Para onde?",
  "Swap start and destination": "Trocar partida e destino",
  "Recent trips": "Viagens recentes",
  "from {place}": "de {place}",
  "Choose where you want to go. Trips use STCP buses and the Metro, with up to 2 changes.": "Escolha para onde quer ir. As viagens usam autocarros STCP e o Metro, com até 2 transbordos.",
  "Loading timetables…": "A carregar horários…",
  "Your location is rough (±{acc}), probably guessed from your network, so this trip could start from the wrong place.": "A sua localização é aproximada (±{acc}), provavelmente adivinhada pela rede, por isso esta viagem pode começar no sítio errado.",
  "Enter a start address": "Escrever a morada de partida",
  "Enter the address": "Escrever a morada",
  "Use it anyway": "Usar mesmo assim",
  "Try GPS again": "Tentar GPS de novo",
  "That place couldn't be found. Choose it again.": "Não foi possível encontrar esse local. Escolha-o de novo.",
  "Couldn't plan this trip ({error}).": "Não foi possível planear esta viagem ({error}).",
  "You're already there — the start and destination are less than 120 m apart.": "Já está lá — a partida e o destino estão a menos de 120 m.",
  "No trip found within 2 changes right now. Try a later time, or a start or destination closer to a stop.": "Nenhuma viagem encontrada com até 2 transbordos agora. Experimente mais tarde, ou uma partida ou destino mais perto de uma paragem.",
  "No trip found within 2 changes. Try a later time, or a start or destination closer to a stop.": "Nenhuma viagem encontrada com até 2 transbordos. Experimente mais tarde, ou uma partida ou destino mais perto de uma paragem.",
  "Later trips": "Viagens mais tarde",
  "= live bus position. Other times are from the timetable.": "= posição do autocarro em direto. Os outros tempos são do horário.",
  "Save a place": "Guardar um local",
  "Address, stop or Metro station": "Morada, paragem ou estação de Metro",
  "Search places": "Procurar locais",
  "Stop {code}": "Paragem {code}",
  "Uses GPS": "Usa o GPS",
  "Saved places": "Locais guardados",
  "Remove {name}": "Remover {name}",
  "Stops & stations": "Paragens e estações",
  "Type at least 3 letters to search addresses.": "Escreva pelo menos 3 letras para procurar moradas.",
  "No addresses found in the Porto area.": "Nenhuma morada encontrada na área do Porto.",
  "Type": "Tipo",
  "Home": "Casa",
  "Work": "Trabalho",
  "Other": "Outro",
  "Name, e.g. FEUP": "Nome, ex.: FEUP",
  "Name": "Nome",
  "Save": "Guardar",
  "Cancel": "Cancelar",
  "This trip has already left or can no longer be caught.": "Esta viagem já partiu ou já não é possível apanhá-la.",
  "See current options": "Ver opções atuais",
  "Walk {n} min ({d}) to {to}": "Andar {n} min ({d}) até {to}",
  "wait {n} min": "esperar {n} min",
  "Change at {stop}": "Transbordo em {stop}",
  "Metro from {stop}": "Metro de {stop}",
  "Bus from {stop}": "Autocarro de {stop}",
  "live, bus {id}": "em direto, autocarro {id}",
  "live": "em direto",
  "Ride {n} stop": "Seguir {n} paragem",
  "Ride {n} stops": "Seguir {n} paragens",
  "Get off at {stop}": "Sair em {stop}",
  "Arrive at {place}": "Chegada a {place}",
  "Save destination": "Guardar destino",
  "Trip back": "Viagem de volta",

  // ask
  "That's a lot of questions in a row: the assistant's per-minute limit is reached. Try again in {wait}.": "São muitas perguntas seguidas: foi atingido o limite por minuto do assistente. Tente de novo daqui a {wait}.",
  "The assistant has reached its daily limit for everyone and is paused. It resets in {wait}. The rest of the app works as usual.": "O assistente atingiu o limite diário para todos e está em pausa. Volta daqui a {wait}. O resto da app funciona normalmente.",
  "You've reached today's limit for the assistant. It resets in {wait}. The rest of the app works as usual.": "Atingiu o limite de hoje do assistente. Volta daqui a {wait}. O resto da app funciona normalmente.",
  "The assistant isn't set up on this server yet. The rest of the app works as usual.": "O assistente ainda não está configurado neste servidor. O resto da app funciona normalmente.",
  "The assistant took too long to answer. Try again.": "O assistente demorou demasiado a responder. Tente de novo.",
  "That question couldn't be sent. Try starting a new chat.": "Não foi possível enviar a pergunta. Experimente começar uma nova conversa.",
  "Couldn't reach the server. Check your connection and try again.": "Não foi possível contactar o servidor. Verifique a ligação e tente de novo.",
  "The assistant couldn't answer right now. Try again in a moment.": "O assistente não conseguiu responder agora. Tente de novo daqui a pouco.",
  "When's the next bus near me?": "Quando passa o próximo autocarro perto de mim?",
  "How do I get home?": "Como vou para casa?",
  "How do I get from Trindade to the airport?": "Como vou da Trindade para o aeroporto?",
  "Which Metro goes to the airport?": "Que Metro vai para o aeroporto?",
  "Nearest pharmacy to me?": "Qual é a farmácia mais próxima?",
  "Check the details: {list} isn't in the app's data for this answer.": "Confirme os detalhes: {list} não está nos dados da app para esta resposta.",
  "Check the details: {list} aren't in the app's data for this answer.": "Confirme os detalhes: {list} não estão nos dados da app para esta resposta.",
  "Ask about buses, Metro, trips or places nearby. Tap a card in the answer to check it.": "Pergunte sobre autocarros, Metro, viagens ou locais perto. Toque num cartão da resposta para confirmar.",
  "Try again": "Tentar de novo",
  "{n} lookup left today": "{n} consulta restante hoje",
  "{n} lookups left today": "{n} consultas restantes hoje",
  "AI answers can be wrong: tap the cards to check.": "As respostas da IA podem estar erradas: toque nos cartões para confirmar.",
  "New chat": "Nova conversa",
  "Ask about getting around Porto…": "Pergunte como andar pelo Porto…",
  "Your question": "A sua pergunta",
  "Send": "Enviar",
  "Thinking…": "A pensar…",
  "Looking it up…": "A procurar…",
  "Searching places…": "A procurar locais…",
  "Planning the trip…": "A planear a viagem…",
  "Checking departures…": "A ver as partidas…",
  "Looking up the line…": "A consultar a linha…",
  "Finding stops nearby…": "A procurar paragens perto…",
  "Looking for places nearby…": "A procurar locais perto…",
  "Checking the time and your location…": "A ver a hora e a sua localização…",

  // chat cards
  "{n} min (live)": "{n} min (em direto)",
  "Last stop: no departures from here": "Última paragem: não há partidas daqui",
  "No departures listed": "Sem partidas na lista",
  "{n} stop": "{n} paragem",
  "{n} stops": "{n} paragens",
  "timetable only": "só horário",
};
