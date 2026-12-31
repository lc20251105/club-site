/* 部署時只要改這個檔案。anon key 與網址本來就是公開的；絕對不要放 service_role key。 */
window.CLUB_CONFIG = {
  clubSlug: 'mami',
  supabaseUrl: 'https://ggvcwvojtgogztbumtmq.supabase.co',
  supabaseAnonKey: 'sb_publishable_FABfAQCYfrQiPbYeDgIdDw_XGGCOskQ',
  /* 登入帳號是 <手機>@這個網域。若 Supabase 不接受 phone.invalid，改成俱樂部自己的網域即可。上線後不要再改。 */
  authEmailDomain: 'phone.invalid'
};
