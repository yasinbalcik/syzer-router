// Shared by the actual main process and the native IPC acceptance test.
module.exports = function registerExpansionHandlers(handle, manager, port) {
  handle('capacity:report', filters => manager().capacityReport(filters));
  handle('capacity:clear', () => manager().clearMeasurements());
  handle('share:save', input => manager().saveShare(input));
  handle('share:renew', id => manager().renewShare(id));
  handle('tunnel:start', input => manager().startTunnel(input));
  handle('tunnel:stop', () => manager().stopTunnel());
  handle('provider:settings', (id,input) => manager().updateProvider(id,input));
  handle('keys:addBulk', (id, input) => manager().addKeys(id, input));
  handle('keys:validateBulk', (id, input) => manager().startKeyImport(id, input));
  handle('keys:bulkStatus', id => manager().keyImportStatus(id));
  handle('keys:cancelBulk', id => manager().cancelKeyImport(id));
  handle('setup:check', input => manager().checkSetup(input, port));
  handle('device:save', input => manager().saveDevice(input));
  handle('device:remove', id => manager().removeDevice(id));
  handle('backup:export', password => manager().exportBackup(password));
  handle('backup:import', (text, password) => manager().importBackup(text, password));
};
