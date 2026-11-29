// Registers the German catalog of @kortex/plugins (the English source text is the key, see
// @kortex/i18n). Imported for its side effect by every module that translates. Private plugins
// register their own catalog (src/private/), which the open-source export leaves out.
import { registerCatalog, type Catalog } from "@kortex/i18n";
import plugins from "./de/plugins.json";

registerCatalog("de", plugins as Catalog);
