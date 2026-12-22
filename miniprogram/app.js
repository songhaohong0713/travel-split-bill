App({
  globalData: {
    // Still the live public hostname. Already released clients call it.
    // This build does not. Do not turn the hostname off until those clients are gone.
    apiBaseUrl: "https://travel-split-api-313004-7-1486947970.sh.run.tcloudbase.com",
    // Console: 微信云托管 → 设置 → 环境 ID. Not the public hostname suffix.
    // This id is public in the mini program package; it is not a secret.
    // Do not change CLOUDBASE_ENV_ID to a new empty env: that variable selects the database.
    cloudEnvId: "travel-split-bill-d2de9oe339ea50",
    cloudService: "travel-split-api"
  },
  onLaunch() {
    if (wx.cloud) wx.cloud.init({ env: this.globalData.cloudEnvId })
    try { require('./services/offline-trips').adoptLegacyLedgers() } catch (_) {}
  }
})
