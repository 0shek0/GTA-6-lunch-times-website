/* Country search: suggests matches while typing and reports the one picked. */
const MAX_RESULTS = 7;

// The map data shortens many names, so both forms should match.
const WORD_FORMS = {
  "barb.": "barbuda", "br.": "british", "dem.": "democratic", "eq.": "equatorial", "fr.": "french",
  "geo.": "georgia", "gren.": "grenadines", "herz.": "herzegovina", "i.": "island", "is.": "islands",
  "n.": "north", "rep.": "republic", "s.": "south", "st.": "saint", "st-": "saint", "ter.": "territory",
  "vin.": "vincent", "w.": "western"
};

const ALSO_KNOWN_AS = {
  "Cabo Verde": ["cape verde"],
  "Côte d'Ivoire": ["ivory coast"],
  "Czechia": ["czech republic"],
  "Dem. Rep. Congo": ["drc", "dr congo"],
  "eSwatini": ["swaziland"],
  "Faeroe Is.": ["faroe islands"],
  "Fr. S. Antarctic Lands": ["french southern"],
  "Macedonia": ["north macedonia"],
  "Myanmar": ["burma"],
  "N. Cyprus": ["northern cyprus"],
  "N. Mariana Is.": ["northern mariana islands"],
  "Netherlands": ["holland"],
  "S. Geo. and the Is.": ["south sandwich islands"],
  "Timor-Leste": ["east timor"],
  "United Arab Emirates": ["uae", "emirates"],
  "United Kingdom": ["uk", "britain", "great britain", "england", "scotland", "wales"],
  "United States of America": ["usa", "us", "america", "united states"],
  "Vatican": ["vatican city", "holy see"]
};

const simplify = (text) => text
  .normalize("NFD")
  .replace(/\p{M}/gu, "")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

function searchEntry(name) {
  const lower = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const expanded = lower.replace(/^st-/, "st- ").split(" ").map((word) => WORD_FORMS[word] || word).join(" ");
  const aliases = (ALSO_KNOWN_AS[name] || []).map(simplify);
  return { name, plain: simplify(name), aliases, words: ` ${[simplify(name), simplify(expanded), ...aliases].join(" ")} ` };
}

// Lower is better, and null is no match.
function matchRank(entry, query) {
  if (entry.aliases.includes(query)) return 0;
  if (entry.plain.startsWith(query)) return 1;
  if (entry.words.includes(` ${query}`)) return 2;
  return query.length > 2 && entry.words.includes(query) ? 3 : null; // "us" shouldn't suggest Austria
}

export function createSearch(onSelect) {
  const input = document.getElementById("search");
  const list = document.getElementById("search-results");
  let entries = [];
  let results = [];
  let active = -1;

  function close() {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function setActive(index) {
    list.children[active]?.classList.remove("active");
    active = index;
    const option = list.children[active];
    if (option) {
      option.classList.add("active");
      option.scrollIntoView({ block: "nearest" });
      input.setAttribute("aria-activedescendant", option.id);
    }
  }

  function update() {
    const query = simplify(input.value);
    if (!query) {
      close();
      return;
    }
    results = entries
      .map((entry) => ({ name: entry.name, rank: matchRank(entry, query) }))
      .filter(({ rank }) => rank !== null)
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
      .slice(0, MAX_RESULTS);

    list.replaceChildren(...results.map(({ name }, index) => {
      const option = document.createElement("li");
      option.id = `search-option-${index}`;
      option.setAttribute("role", "option");
      option.textContent = name;
      return option;
    }));
    if (!results.length) {
      const empty = list.appendChild(document.createElement("li"));
      empty.className = "search-empty";
      empty.textContent = entries.length ? "No country found" : "Loading countries…";
    }
    active = -1;
    input.removeAttribute("aria-activedescendant");
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (results.length) setActive(0);
  }

  function choose(index) {
    const result = results[index];
    if (!result) return;
    input.value = result.name;
    close();
    input.blur(); // also puts a phone's keyboard away, to show the globe
    onSelect(result.name);
  }

  input.addEventListener("input", update);
  input.addEventListener("focus", () => input.select());
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    } else if (!list.hidden && results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((active + step + results.length) % results.length);
    }
  });

  // Pressing an option must not blur the input, which would close the list first.
  list.addEventListener("pointerdown", (event) => event.preventDefault());
  list.addEventListener("mousedown", (event) => event.preventDefault());
  list.addEventListener("click", (event) => {
    const option = event.target.closest("[role=option]");
    if (option) choose([...list.children].indexOf(option));
  });

  return {
    setCountries(names) {
      entries = names.map(searchEntry);
      if (document.activeElement === input) update();
    }
  };
}
