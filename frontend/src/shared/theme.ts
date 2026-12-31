import type { ThemeConfig } from 'ant-design-vue/es/config-provider/context'

const CLAY = '#C6613F'

/** 狀態的淡底與框，Tag 與 Alert 共用 */
const statusTint = {
  colorSuccessBg: '#EFF1E9',
  colorSuccessBorder: '#CBD2B8',
  colorWarningBg: '#FAF3E3',
  colorWarningBorder: '#E8CF9A',
  colorErrorBg: '#FBEDEC',
  colorErrorBorder: '#EBC3C0',
  colorInfoBg: '#EDF2F8',
  colorInfoBorder: '#C3D4E7',
}

/** 勾選類：全域主色是墨黑，勾選狀態另用陶土色 */
const checkable = { colorPrimary: CLAY, colorPrimaryHover: '#AD5233' }

/** 輸入類的 focus 邊框與外圈 */
const inputFocus = { colorPrimaryHover: CLAY, controlOutline: 'rgba(198, 97, 63, 0.28)' }

/** 後台共用的 ant-design-vue 主題，色值依 E-989 設計稿 */
export const adminTheme: ThemeConfig = {
  token: {
    colorPrimary: '#141413',
    colorPrimaryHover: '#35342F',
    colorPrimaryActive: '#000000',
    colorLink: '#AD5233',
    colorLinkHover: '#9C4A2C',
    colorTextPlaceholder: '#6E6C66',
    colorBgLayout: '#FAF9F5',
    colorFillQuaternary: '#F0EEE6',
    controlItemBgActive: '#F0EEE6',
    colorFillAlter: '#F5F3EC',
    controlItemBgHover: '#F5F3EC',
    controlItemBgActiveHover: '#F5F3EC',
    colorBgContainerDisabled: '#F5F3EC',
    colorText: '#141413',
    colorTextSecondary: '#52514E',
    colorTextQuaternary: '#898781',
    colorTextDisabled: '#898781',
    colorTextTertiary: '#6E6C66',
    colorIcon: '#898781',
    colorBorder: '#E3DFD5',
    colorBorderSecondary: '#EDEAE1',
    colorSuccess: '#788C5D',
    colorInfo: '#6A9BCC',
    colorWarning: '#D9A441',
    colorError: '#C73E3E',
    colorBgSpotlight: 'rgba(20, 20, 19, 0.92)',
  },
  components: {
    Menu: { colorItemBgSelected: '#F0EEE6', colorItemTextSelected: '#141413', colorItemBgHover: '#F5F3EC' },
    Tag: {
      ...statusTint,
      colorSuccess: '#5D7044',
      colorWarning: '#8A6516',
      colorError: '#A83A3A',
      colorInfo: '#3E6690',
      // 沒有狀態的 Tag 維持純灰，不跟著全域的暖色走
      colorFillAlter: '#fafafa',
      colorBorder: '#d9d9d9',
      colorText: 'rgba(0, 0, 0, 0.88)',
    },
    Alert: { ...statusTint, colorText: '#141413' },
    Typography: { colorSuccess: '#5D7044', colorWarning: '#8A6516' },
    Progress: { colorInfo: '#141413' },
    Spin: { colorPrimary: CLAY },
    Button: { colorErrorHover: '#A83A3A', colorErrorBorderHover: '#A83A3A' },
    Switch: { colorPrimary: CLAY, colorPrimaryHover: CLAY },
    Checkbox: checkable,
    Radio: checkable,
    // 樹狀下拉的勾選框讀 TreeSelect 的 token，不讀 Checkbox 的
    TreeSelect: checkable,
    Input: inputFocus,
    InputNumber: inputFocus,
    Select: inputFocus,
    DatePicker: inputFocus,
  },
}
