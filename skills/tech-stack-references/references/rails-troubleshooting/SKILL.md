---
name: rails-troubleshooting
description: "Rails tests failing with 403 Forbidden, Blocked hosts, or JSON::ParserError on a DOCTYPE, or Sorbet reporting 100+ \"Method does not exist\" after adding gems. Known-fix playbook for Rails 8 host authorization and tapioca RBI regeneration."
---

# Railsトラブルシュート定石集

症状から即座に原因へ到達するための確定済み対処集です。

## Rails 8のhost authorizationがテストをブロックする

症状はIntegrationTestやrequest specの最初のアサーションがJSON::ParserError: unexpected character: '<!DOCTYPE'で落ちることです。Rails 8ではActionDispatch::HostAuthorizationがtest環境でもデフォルト有効で、IntegrationTestのget/postはHost: www.example.comで送るため、403 ForbiddenのHTMLエラーページが返ります。

対処はconfig/environments/test.rbに次を追加することです。

```ruby
config.hosts << "www.example.com"
config.hosts << "example.org"
```

## Sorbetエラーが急に大量発生する

症状はbundle exec srb tcがMethod foo does not exist on T.class_of(Bar)を100件以上まとめて吐くことです。tapiocaは依存内容のスナップショットをsorbet/rbi/gems/に固定するため、新gem追加、モデル変更、DSL拡張（validates、scope、新association、新controller）に自動追従しません。tapioca initは冪等で2回目は再生成しません。

対処は必ず次の2つをセットで流すことです。

```bash
bundle exec tapioca dsl        # ActiveRecord/Action*のDSL由来RBIを更新します
bundle exec tapioca gems --all # gem RBIを再生成します
bundle exec srb tc             # 再検査します
```

CLIがNo errors!と言っているのにVSCodeのSorbet LSPが古いエラーを表示し続ける場合は、コマンドパレットからSorbet: Restartを実行してLSPにRBIを再読み込みさせます。

大量エラーを見たらコードが壊れたと先入観を持たず、まずtapioca gems --allを試します。1分で済みます。
