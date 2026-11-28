// Harness for scripts/shared-get.browser.test.mjs: exposes the real lib/api.ts clients whose GETs are
// shared while in flight (settingsApi.getUserSettings, usersApi.getUserProfile, menuItemsApi.getMenuItems).
import { menuItemsApi, settingsApi, usersApi } from "@/lib/api";

(window as any).__clients = { settingsApi, usersApi, menuItemsApi };
