"""Optional local vocabulary for the final prompt. Never restrict model output."""
import csv
from functools import lru_cache
import re


def spelling(text):
    return "_".join(text.strip().casefold().replace("_", " ").split())


class Vocabulary:
    def __init__(self, rows=()):
        self.tags = set()
        names = set()
        aliases = {}
        for row in rows:
            if len(row) < 3 or not row[2].isdigit():
                continue
            name, category = spelling(row[0]), row[1]
            names.add(name)
            # Artist, character and copyright names can be homonyms of ordinary words.
            general = category == "0" and re.fullmatch(r"[a-z0-9][a-z0-9_'-]{0,47}", name)
            if general:
                self.tags.add(name)
            if len(row) > 3 and row[3]:
                for alias in row[3].split(","):
                    alias = spelling(alias)
                    if not alias:
                        continue
                    if not general or aliases.setdefault(alias, name) != name:
                        aliases[alias] = None
        # Never change an existing tag, or guess between multiple meanings.
        # A bare word can expand into an unrelated concept (pipe -> smoking_pipe,
        # highlights -> streaked_hair). Leave those for the scene writer.
        self.aliases = {k: v for k, v in aliases.items() if v and k not in names
                        and ("_" in k or "_" not in v or k == v.replace("_", ""))}

    def normalize(self, text):
        match = self.aliases.get(spelling(text))
        return match.replace("_", " ") if match else text

    def hints(self, wishes, parts):
        """Offer spellings for phrases already in the brief, longer matches first."""
        found = {spelling(self.normalize(part)) for part in parts}
        result = []
        for phrase in wishes.splitlines():
            for segment in re.split(r"[,.;:]", phrase.casefold()):
                words = re.findall(r"[a-z0-9'-]+", segment)
                for size in (3, 2, 1):
                    for i in range(len(words) - size + 1):
                        term = "_".join(words[i:i+size])
                        if term in {"one", "two", "the", "and", "her", "him", "his", "its", "with", "from",
                                    "into", "out", "over", "under", "for", "off", "near", "while", "through"}:
                            continue
                        name = self.aliases.get(term, term)
                        if len(term) < 3 or name in found:
                            continue
                        if name not in self.tags:
                            # Inflections are hints only. Never stem a returned tag.
                            if size != 1 or not term.endswith("s"):
                                continue
                            forms = [term[:-1], term[:-1] + "ing"]
                            if term.endswith("es"):
                                forms.append(term[:-2] + "ing")
                            name = next((v for v in forms if v in self.tags), None)
                        if name and name not in found:
                            found.add(name)
                            result.append(name)
                            if len(result) == 40:
                                return result
        return result


@lru_cache(maxsize=1)
def _read(path, stamp, size):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return Vocabulary(csv.reader(stream))


def load(folder):
    path = folder / "danbooru.csv"
    try:
        stat = path.stat()
        return _read(path, stat.st_mtime_ns, stat.st_size)
    except (OSError, UnicodeError, csv.Error):
        return Vocabulary()
