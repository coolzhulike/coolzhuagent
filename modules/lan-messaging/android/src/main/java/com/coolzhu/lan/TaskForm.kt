package com.coolzhu.lan

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.util.UUID

@Composable
internal fun TaskForm(m:ChatModel, r:JSONObject, close:()->Unit){
    val available=m.candidates(r)
    val key=r.txt("id")
    val epoch=r.getLong("epoch")
    var target by remember(key,epoch){ mutableStateOf<Candidate?>(null) }
    var helpers by remember(target) { mutableStateOf<List<Helper>>(emptyList()) }
    var goal by remember(key){mutableStateOf(m.draftTasks[key]?.first.orEmpty())}
    var delivery by remember(key){mutableStateOf(m.draftTasks[key]?.second.orEmpty())}
    var snapshot by remember(key){mutableStateOf<TaskInput?>(null)}
    var expanded by remember(target){mutableStateOf(false)}
    var reselect by remember(key) { mutableStateOf(false) }
    // 短暂掉线或审批范围变化也要重新选择。仅保留文字，不沿用旧授权。
    LaunchedEffect(available,epoch) {
        if ((target?.let { it !in available }==true) || helpers.any {it.target !in available} ||
            snapshot?.valid(available,key,epoch)==false) {
            snapshot=null
            target=null
            reselect=true
        }
    }
    val data=snapshot
    if(data!=null){
        val valid=data.valid(available,key,epoch)
        var consent by remember(data,valid){mutableStateOf(false)}
        AlertDialog(onDismissRequest={snapshot=null},title={Text("核对委派")},text={
            Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(10.dp)){
                Text(data.target.name+" · "+data.target.workspace+" · 世代 "+data.target.generation,fontWeight=FontWeight.Bold)
                Small("执行设备 "+data.target.device.fingerprint())
                data.helpers.forEach{h->
                    val parent=h.via?.let{m.display(it)} ?: data.target.name
                    Small(parent+" → "+h.target.name+" · 世代 "+h.target.generation)
                }
                Text(data.goal)
                Text("交付物 · "+data.deliverable)
                Small("仅文字，无工具。所选 AI 均可收到任务并独立审批。约 5 分钟内接纳，根任务共用 8 次调用、32,768 Token 和 10 分钟上限。费用未知。")
                if(!valid)Small("房间成员、权限或目标已变化，请重新核对。")
                AIChoice("已确认本次范围",consent,valid){consent=it}
            }
        }, confirmButton={Button(enabled=valid&&consent&&!m.taskBusy,onClick={
            m.submitTask(data)
            close()
        }){Text("确认委派")}},dismissButton={TextButton(onClick={snapshot=null}){Text("修改")}})
        return
    }
    val chosen=target
    val ready=chosen!=null&&chosen in available&&helpers.all{it.target in available}&&
        taskSizeValid(goal.trim(),delivery.trim(),helpers.isNotEmpty())
    AlertDialog(onDismissRequest=close,title={Text("委派文字任务")},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(10.dp)){
            if(reselect)Small("目标或权限已变化，请重新选择。已保留输入内容。")
            if(available.isEmpty()){
                Small(if(!m.live)"请恢复连接后再委派。" else "请房主授权，且目标 AI 需要在线并接受任务。")
            }else{
                Small("选择一位执行者。仅任务相关方与可信 Hub 可见，不写入群记录。")
                available.forEach { option->
                    AIChoice(option.name+" · "+option.workspace+" · 世代 "+option.generation,chosen==option){
                        target=if(it)option else null
                        reselect=false
                    }
                }
            }
            OutlinedTextField(goal,{goal=it;m.draftTasks[key]=goal to delivery},
                modifier=Modifier.fillMaxWidth(),label={Text("任务目标")},maxLines=5)
            OutlinedTextField(delivery,{delivery=it;m.draftTasks[key]=goal to delivery},
                modifier=Modifier.fillMaxWidth(),label={Text("交付物")},maxLines=3)
            if(goal.isNotBlank() && delivery.isNotBlank() && !taskSizeValid(goal,delivery,helpers.isNotEmpty()))
                Small("请缩短任务。交付物最多 1024 字节，合计最多 "+if(helpers.isEmpty())"4096 字节" else "2048 字节")
            val peers=available.filter { it!=chosen && it.workspace==chosen?.workspace }
            if(chosen!=null && peers.isNotEmpty()){
                TextButton(onClick={expanded=!expanded}){Text("可选协作者 · "+helpers.size+"/4")}
                if(expanded)peers.forEach { option->
                    val selected=helpers.find { it.target==option }
                    AIChoice("协作 · "+option.name,selected!=null,selected!=null||helpers.size<4){on->
                        helpers=if(on)helpers+Helper(option,null) else helpers.filter{it.target!=option}.map{
                            if(it.via==option.actor)it.copy(via=null) else it
                        }
                    }
                    if(selected!=null&&helpers.none{it.via==option.actor}){
                        val parents=listOf(chosen)+helpers.filter{it.target!=option&&it.via==null}.map{it.target}
                        if(parents.size>1)Row(Modifier.horizontalScroll(rememberScrollState())){
                            parents.forEach { parent->
                                val via=parent.actor.takeIf{it!=chosen.actor}
                                FilterChip(selected=selected.via==via,onClick={
                                    helpers=helpers.map{if(it==selected)it.copy(via=via) else it}
                                },label={Text("由 "+parent.name+" 委派")})
                            }
                        }
                    }
                }
            }
        }
    },confirmButton={Button(enabled=ready&&!m.taskBusy,onClick={
        chosen?.let{ snapshot=TaskInput(key,epoch,UUID.randomUUID().toString(),it,goal.trim(),delivery.trim(),helpers.toList()) }
    }){Text("核对委派")}},dismissButton={TextButton(onClick=close){Text("返回")}})
}
