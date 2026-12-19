App({
  globalData: {
    // Still the live public hostname. Already released clients call it.
    // This build does not. Do not turn the hostname off until those clients are gone.
    apiBaseUrl: "https://travel-split-api-313004-7-1486947970.sh.run.tcloudbase.com",
    // Console: 微信云托管 → 设置 → 环境 ID. Not the public hostname suffix.
    // Leave the placeholder only in source. A build that still has it fails
    // before any request. Do not change CLOUDBASE_ENV_ID to a new empty env:
    // that variable selects the database.
    cloudEnvId: "REPLACE_WITH_CLOUDBASE_ENV_ID",
    cloudService: "travel-split-api"
  },
  onLaunch() {
    if (wx.cloud) wx.cloud.init({ env: this.globalData.cloudEnvId })
  }
})
