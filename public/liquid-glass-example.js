const app = LiquidGlass.create('#app', {
  background: 'sunset',            // 'grid' や '#ff8800'、画像のURLでもいい
  safeArea: true,                  // iPhoneの切り欠きをよける
  header: {
    menu: [
      { icon: 'copy', text: 'コピー' },
      { icon: 'trash', text: '削除', destructive: true, separator: true }
    ],
    buttons: [{ icon: 'heart', iconOn: 'heartf', on: false, color: 'pink' }],
    action: { text: '完了', onTap: () => app.scrollTo(0) }
  },
  pages: [
    { icon: 'home', label: 'ホーム', items: [
      { type: 'title', text: 'はじめまして' },
      { type: 'button', text: 'アラートを出す', style: 'prominent', width: 'fill',
        onTap: async () => {
          const n = await app.alert({ title: '削除しますか？', message: '元に戻せません', buttons: ['キャンセル', 'OK'] });
          app.set('result', { text: n === 1 ? 'OKを押した' : 'キャンセルした' });
        } },
      { type: 'text', id: 'result', text: 'まだ何も押してない' },
      { type: 'card', items: [
        { type: 'slider', label: '音量', value: 0.5 },
        { type: 'toggle', label: '通知', value: true }
      ] }
    ] },
    { icon: 'list', label: 'リスト', items: [
      { type: 'title', text: 'リスト' },
      { type: 'list', items: ['りんご', 'みかん', 'ぶどう'], onTap: q => app.alert(q.text) }
    ] }
  ]
});
