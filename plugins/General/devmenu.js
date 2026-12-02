// DEV MENU — rendered through the shared MaloneX category-menu system.
import { makeCategoryMenu } from '../../lib/categoryMenu.js';

export default makeCategoryMenu({
  name: "devmenu",
  aliases: [],
  description: "Displays only the Dev menu",
  dir: "Dev",
  display: "DEV MENU",
  icon: "🧑‍💻"
});
