const api=require('../../services/api')
const ui=require('../../services/ledger-view')
const {CURRENCY_LABELS}=require('../../services/money')
Page({
  data:{name:'',currency:'CNY',currencies:['CNY','HKD','MOP','JPY','USD','KRW','EUR'],currencyLabels:CURRENCY_LABELS,startDate:'',endDate:'',currencyOpen:false,creating:false,error:'',cadence:'daily'},
  onName(e){this.setData({name:e.detail.value,validName:!!e.detail.value.trim()})},
  onDates(e){this.setData({startDate:e.detail.start,endDate:e.detail.end})},
  openCurrency(){this.setData({currencyOpen:true})},
  closeCurrency(){this.setData({currencyOpen:false})},
  chooseCurrency(e){this.setData({currency:e.currentTarget.dataset.currency,currencyOpen:false})},
  // Daily by default: when a trip is created only its creator is on it.
  chooseCadence(e){this.setData({cadence:e.currentTarget.dataset.cadence,error:''})},
  stop(){},
  createTrip(){return ui.createTrip.call(this)},
})
